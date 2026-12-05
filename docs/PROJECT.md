# A project

A project holds one painting, its authored plans and specs, and the current
parts, rig, motion and direction. `project.json` binds data produced by Create
writers. Relay the owner's exact chat words through a writer when recording
a choice or an optional signoff. Review comments bind the files they saw.

The record schema is `rig-create/project@0`. Start from the
[empty template](../templates/project.json) or read the
[current worked example](../templates/example-current/project.json).
The [frozen numbered record](../templates/example-numbered/example-project.json)
documents the earlier format. Sections labelled historical describe retained
records and their readers.

## Layout

```text
<project>/
  project.json         recorded plans, choices, progress and current output bindings
  AGENTS.md            current workflow and entry points; CLAUDE.md imports it
  inputs/              immutable painting, references and authored source plates
  plans/               step plans in the owner's language
  specs/               authored configuration, motion and direction inputs
  evidence/            retained reports, receipts and comment evidence
  outputs/parts/       current assembled parts
  outputs/rig/         current checked rig
  outputs/motion/      current render
  outputs/direction/   current composed take
  derived/             regenerable intermediates
  scratch/             disposable work
```

`rig-create init <dir>` writes the project record, guide, Git repository and
package pins. A collection member instead shares its
[collection's repository](COLLECTIONS.md#making-one).

Build each replacement in an adjacent staging directory such as
`outputs/rig.next/`. `record` validates the relevant producer reports
and records the dependency hashes, then replaces the canonical directory.
Follow `next` to rebuild stale dependents in dependency order.

`rig-create history [<dir>] [--json]` reads Create step-data commits reachable
from Git HEAD. An entry that holds both `specs` and `outputs/parts` includes a
`back:` command to restore those paths and run `next`. Preserve unfinished
changes before restoring. Rebind the restored parts with
`rig-create record parts --from outputs/parts --config <restored-config>`,
then rebuild the affected dependents. Older numbered outputs are described
under [Versions](#versions).

## Data is split by lifetime

| Data | Lifetime |
| --- | --- |
| `project.json`, `inputs/`, plans, `specs/` | Keep in Git. Register a changed immutable input under a new name. |
| `evidence/` | Keep the small reports and the files needed to read stored evidence and comments. |
| `outputs/parts/` | Current source-derived parts. Create tracks this tree when recording canonical parts. |
| `outputs/rig/`, `outputs/motion/`, `outputs/direction/` | Current regenerable outputs. The record keeps their identities and dependencies. |
| `derived/`, `scratch/` | Working data. Carry any inputs that cannot be regenerated in tracked paths. |

Keep earlier numbered records and their referenced evidence when using a historical reader.

### Moving an accepted project

Copy the project directory with its original `outputs/` and any bound inputs
outside Git, such as a layer under `derived/`. Keep the recorded bytes at the
same project-relative paths. A Git clone carries only tracked files, which
normally include `outputs/parts/` but omit the current rig, motion and
direction output trees. When starting from a clone, copy the missing bound
files from the source project. Run `rig-create interview --check <dir>` to
verify the restored project and its existing signoffs.

If the original files are unavailable, restore the authored inputs and use
the existing producer and `rig-create record` commands to rebuild upstream
first: parts, rig, motion, then direction. Use `rig-create next <dir>` to
inspect the findings and any available moves. Refresh any composition options
whose recorded context changed. If the project has a signoff whose target
changed, relay a new signoff using the owner's words. Run
`rig-create interview --check <dir>` after recovery.

## Stages

Use the stage names to see where work stands. The usual sequence is:

| User step | Project stage | Work |
| --- | --- | --- |
| Parts and meshes | `parts` | Propose the parts plan, prepare layers, assemble and check the parts, then record and inspect them. |
| Rigging interview | `rigging` | Plan the bones, deformation and physics from the current parts and structure. |
| Rig and animation | `motion` | Build, check and record the rig, inspect it on a fixed camera, then render and record motion before advancing to direction. |
| Direction | `direction` | Propose the direction plan, register the background, ask one composition choice in chat, then compose, record and inspect the take. |

The canonical `stage_values` are `parts`, `rigging`, `motion`, `direction`,
`accepted` and `paused`, in that order. An older cursor maps to the first step
whose work that cursor leaves unproven.

| Older project cursor | Canonical cursor |
| --- | --- |
| `interview`, `plan-approved`, `parts`, `parts-review` | `parts` |
| `rigging-interview`, `rigging`, `rig-review` | `rigging` |
| `post-interview`, `post` | `motion` |
| `direction-review` | `direction` |
| `accepted` | `accepted` |
| `paused` | `paused` |

`next` reports the canonical cursor and uses the stored stage and bound
artifacts to find the remaining work. New cursor writes and movement entries
use the canonical IDs. Stored history, signoff identities, amendment and
correction targets, and interview option-set stage identities keep their
original IDs.

Tell the owner each step plan once in chat. Writers, builds and publishing
do not wait for a signature or approval. Use `next` before advancing and
`interview --check` at the completed step boundaries. Dependency hashes
decide what to rebuild even after `accepted`. The `paused` state has
[its own pause and resume commands](#pausing-and-resuming).

### Refusals a record already carries

A writer validates its whole candidate with `checkProject` and refuses only a
refusal the record as read did not already carry. The baseline is that check at
write time and is never stored. Findings match by code and path with
multiplicity, so a carried code at a new path is new, and the refusal names only
the new code. `record`, `signoff`, `step-status`, `pause`, `resume`, `amend`,
and the interview, plan, scene, direction, and correction writers follow this
rule (as the historical numbered writers did). Each writer's own pre-checks are
unchanged, and `check` still reports every carried refusal.
`advance` still needs 0 refusals: it is the stage boundary. A check that stops
early (an unreadable record, `SCHEMA_UNKNOWN`, `STAGE_UNKNOWN`) read nothing
after that point, so it gives no baseline to any writer above: each one refuses
on such a record, and a pending answer's stored `refusal_baseline` does not
stand in for it.

### Recording forward progress

```sh
rig-create advance <stage> [<project dir>] [--json]
rig-create advance rigging --retain-parts-check evidence/parts-check.json
rig-create advance rigging --parts-check evidence/parts-check.json --parts <assembled dir>
rig-create step-status <step> <status> --by <who> [<project dir>] [--note-file <path>] [--json]
```

On the current path, `advance` records progress without collecting a
signature. It takes no `--by` or words of its own (`ADVANCE_WORDS_REMOVED`).
The reader preserves signature references that older moves already bind.
Routine plan completion is derived from recorded evidence. `step-status`
records execution status and its operator for explicitly tracked steps.

Arrival at `rigging` or `direction` permits the new step's silent-item
findings so its inputs can be recorded there.
Finish the plan or chat choices, read `next` again, and run the check
before leaving the stage.

For recorded current Parts, `next` can offer `--retain-parts-check`.
The advance checks the report against `current.parts.report.sha256` and the
live assembled files, then saves the same report bytes to a fresh evidence
path as part of the move.

The move from `parts` to `rigging` also takes `--parts-check <report>
--parts <assembled dir>`, both project-relative: the `parts-check.json` that
`rig-parts check-parts` wrote for the assembled parts, retained in the project
as evidence with the root it was run on. Write the report
straight into `evidence/` (`check-parts --out <project>/evidence`, as `next`
prints it): the move binds the report's bytes and every later `check` rereads
them, so a report under `derived/`, `outputs/` or `scratch/`, which a clone
does not carry, is refused. Supply both flags for an explicit report. These
options apply only to this move. The report must pass (`exit_code` 0, no
`refusals`) and match the parts on disk at the move. Its HOLE rows, defect
classes parts cannot measure yet, are printed one named line each and stored.
HOLE rows report unmeasured defects and allow the move to proceed.
See [Parts-stage check at the parts → rigging move](CHECKS.md#parts-stage-check-at-the-parts--rigging-move).

`advances[]` retains `{ stage, from_stage, at, source?,
steps_before, signoff, signoffs_before, order, post_not_passed, parts_check? }`,
with `parts_check { path, sha256, spec, parts, exit_code, holes, reported }` on
a `parts` → `rigging` move, copied from the report and bound by its sha256. The clock supplies `at`,
and `signoff` is the stable `{ stage, checkpoint, at }` identity of the live stage-level signature at the move, or `null` when there is none; it authorizes nothing.
Entries written before advance stopped taking words also carry the mover's `by` and UTF-8 `verbatim`;
they stay valid when both are strings and `by` is not `agent`.
`steps_before` retains each step id, required phase and status at the move.
For routine rows, the snapshot uses the completion derived at that time.
`signoffs_before` preserves the approval identities present at the move,
including tied timestamps. Reordering signatures preserves these references.
`order` records the move's stage order so later adoption preserves historical
moves. `post_not_passed` captures whether every
post item was not applicable at the move. A historical post-interview to
accepted skip reads this boolean snapshot, so reopening and later applicable
post answers preserve the earlier authorized move. The current frontier still
uses current post answers. Forward history grants no approval cutoff.
Earlier plan re-signatures do not revoke later approvals. Among live approvals,
the furthest closing stage supplies the frontier, using its latest signature
by time and then array position. Reopen and amendment rules still invalidate
approvals. An earlier re-signature leaves the later live stage target unchanged.

An advance may name a canonical stage (#981). On the current path,
`advance accepted` requires reaching `direction`, completing the direction
work rows, recording a live `current.direction` and publishing it with
`rig-create job open --current direction`. Review must acknowledge the
recorded files and direction spec in the project's writer-bound job.
The advance keeps that acknowledgment in `advances[].direction_publication`
so `check` and `handoff` can read it after the job closes or the private
outbox is lost. If every post answer is not applicable, the accepted
boundary can start at `motion`. Advances need no signature.

For explicitly tracked steps, `step-status` runs in any stage and records one transition from `pending`
(also the absent status) to `in-progress` to `done`. A `done` step may return
to `in-progress` to run again. A step left at `at-checkpoint` by an earlier
release can continue to `done` through the same writer.
Each new `status_history[]` entry contains
`{ schema: "rig-create/step-status@2", from_status, status, by, at }`.
`--note-file <path>` optionally retains verbatim UTF-8 text as `note` and its byte
sha256 as `note_sha256`. The readable file must contain 1–1,000 bytes and no
control characters except newline. Both keys are absent without the flag.
An authored `turn` step that belongs to a derived rig output group requires
the note for an exception transition.
Retained events without the new schema preserve and validate their historical
`checkpoint_required` snapshot and `signoff` binding. Status and its history
stay outside the signed plan hash.
History must link: each advance or reopen leaves from the stage the previous
move reached. A current project starts at `parts`. Each status entry starts from the
previous entry's status, or `pending` first and after a reopen or amendment
reset. The chain must agree with any stored `status`. A reopen's `steps_before` holds each
step's chained status at the reopen. Breaks are `STAGE_MOVE_UNLINKED`,
`STEP_STATUS_UNLINKED` and `REOPEN_STEP_UNLINKED`, dated by
`PROGRESS_HISTORY_SINCE` (CHECKS.md).
Both writers reconcile `stage_values` with the canonical order and run the
same complete `checkProject` candidate validation before writing. Refused
writes leave `project.json` byte-identical. Neither writer runs a producer.

### Pausing and resuming

```sh
rig-create pause --by <who> [--verbatim-file <file>] [--source <text>] [<project dir>] [--json]
rig-create resume <stage> --by <who> [--verbatim-file <file>] [--source <text>] [<project dir>] [--json]
```

On the current path, a person uses `pause` to record the stop and set `stage`
to `paused`. Numbered projects still require a human `signoff paused` dated at
or after the latest recorded move. `resume`
sets `stage` back to the canonical stage the project was paused from, and refuses any
other target (`RESUME_STAGE_MISMATCH`). A project paused by hand before the
writer existed resumes at the stage its latest recorded move reached. Pausing
a paused project, resuming one that is not paused, and pausing at `accepted`
are refused by name. A historical reopen can also account for leaving `paused`.

Both append to `pauses[]`. A pause records `{ from_stage, stage: "paused",
order: "steps", by, at, verbatim, source?, signoff }`, with `signoff: null` for
current-path pauses from `CURRENT_PAUSE_SINCE` and a stable
`{ stage, checkpoint, at }` identity for signed pauses. A resume records
`{ from_stage: "paused", stage, order: "steps", by, at, verbatim, source? }`.
The clock supplies `at`. The history is kept apart from `advances[]` and `reopens[]`,
so their linkage (`STAGE_MOVE_UNLINKED`) and the rule that `stage` equals the
latest recorded move read the same records as before. The check validates the shape of each entry
(`PAUSE_MALFORMED`). Both writers run the complete `checkProject` candidate
validation before writing and replace `project.json` in one rename; refused
writes leave it byte-identical.


### Reopening a passed stage

Existing records may contain `reopens[]` from the retired stage-reopen
writer. Each entry records the target `stage`, the previous `from_stage`,
`by`, `at`, `verbatim` and `steps_before`. Review-sourced entries retain
the linked act and its provenance. Owner-chat entries retain the exact words
and the authority recorded in `source`, `said_at` and `relayed_by`.

The check verifies the entry against its own `from_stage` and the signatures
and versions dated no later than the entry. The target has to be a previously
reached stage other than `paused` or `accepted`. `steps_before` records the
pre-reset status of steps at the target stage and later, omitting `status`
where it was absent. Step history validates the snapshot.

For each stage, a signature or checkpoint is live only if dated strictly
after every reopen that covers the stage. Successive cutoffs accumulate.
Signatures, verdicts and builds stay in history. If the cutoff covers
rig-review, live handoff requires a later build and acceptance. A cutoff
covering only post work preserves the unaffected rig acceptance.

Use a fresh option set and `interview-answer` for an
[interview correction](INTERVIEW.md#public-writers-and-review-ingestion).
Use a forward amendment for an artifact change.

### Forward amendments

Raise a correction against an artifact and its owning stage with the public
writer. The stage is chosen explicitly by the person recording the correction.

```sh
rig-create amend parts --kind part --target panel --change inputs/replacement.svg \
  --by owner --verbatim-file correction.txt
```

`amendments[]` retains `{ target, by, at, verbatim, source?, changes }`.
`target` contains `{ stage, kind, id }`, where new amendments use `part`,
`config-field`, `motion-track` or `interview-answer`. `id` names the artifact,
config pointer, track or answer (question id or answer path). Stored
`parts-review` amendments with `kind: "draft"` still validate.
`changes` contains `{ path, sha256 }` for every repeated `--change` file.
The writer reads and hashes those files under the project. These are declared
new inputs retained as historical byte identities. Checking history validates
their shape and does not require the mutable working files to retain those
bytes forever. `at` comes from the clock, and UTF-8 words are retained unchanged.
An agent signer is refused. Optional `--source` records the origin separately.

Historical amendments can retain a correction to the verdict on a numbered
draft. To do new work, record the corrected output with
`rig-create record parts --from <producer out> --config <rig config>`. Use
`rig-create record parts --adopt` to carry forward an eligible retained
output. Record a `structure-snapshot` before relaying any owner chat signoff
with `rig-create signoff parts-review --owner-chat`.
For historical changed-parts signatures recorded at `rigging`, see the
[recorded approval exception](#signing-amended-parts-at-rigging).

An amendment invalidates approvals at its owning stage or later, subject to the
checkpoint bindings below. The time cutoff is the same as for a historical
reopen. The reason for each lapse is exactly
`no binding proves independence`, with the fixed gap row below. Upstream means
every ordered stage preceding the amended stage. Its live approvals remain
live and its plan-step states are preserved.

| Approval kind | Missing proof from the step-0 census |
| --- | --- |
| `interview` | G1, approved answer and input set |
| `plan-approved` | G2, answer contents and consumed inputs |
| `parts` checkpoint | G3, executed inputs and checked outputs |
| `parts-review` | G5, comparison inputs and rendered-stack input binding |
| `rigging-interview` | G2, answer contents and consumed inputs |
| `rigging` checkpoint | G3, executed inputs and checked outputs |
| `rig-review` signature or accepted verdict | G7, review target and evidence |
| `post-interview` | G2, answer contents and consumed inputs |
| `post` checkpoint | G3, executed inputs and checked outputs |
| `direction-review` signature or accepted verdict | G7, review target and evidence |
| An explicitly recorded `accepted` stage signature | G9, acceptance input closure |

The fixed table is `AMENDMENT_APPROVAL_GAPS` in `src/amend.ts`. The remaining
census rows cover producer derivation (G4), approval granularity (G6), field
consumption (G8), build closure (G9) and opaque producer resolvers (G10).
This table identifies missing proof for the approval kind. It does not assert
that one gap alone suffices to prove independence.

The extension point is `keepByBinding()` and the report field is
`keep_by_binding`. An `interview-answer` amendment names a question of the
interview by id or answer path. It resets only the plan steps whose `rests_on` names that answer.
The other steps keep their status, and their own approvals stay live for them.
Its report moves a checkpoint approval of such a step to `keep_by_binding`.
Stage signatures and verdicts at or after the amended stage still lapse.
`next` cites the amendment on redo moves for steps from earlier stages
(`AMENDED_STEP`, `plan.steps[<id>]`). A record from the earlier writer,
which reset every later step, still checks.

A `motion-track` amendment at `rigging` resets `motion` and all dependent post
steps (`camera`, `timing` and `composition`). Other rigging steps keep their
status. The amendment lapses the `motion` checkpoint and approvals for the rig
and subsequent stages. Checkpoints for other rigging steps stay live and appear
in `keep_by_binding` if no other cutoff lapsed them.
Records from the earlier writer may still contain a full suffix reset.
Other amendment scopes lapse all approvals in their stage suffix and leave
`keep_by_binding` empty.

`interview --check` adds `amendments[]` only on amended records. Each entry
names the target, every invalidated signature and accepted verdict by record
path, its stage/checkpoint, reason and gap, the still-live upstream approvals,
and the keep-by-binding list. A new signature remains a separate act
from the lapsed historical one. Multiple amendments and reopens accumulate
cutoffs, so a narrower amendment cannot revive an earlier invalidation.

The amendment writer leaves `project.stage` in place and retains the previous
approvals and versions. It clears any stored `status` on affected compact rows.
Follow `next` to rebuild and record stale outputs in dependency order. The
amendment sets affected explicitly tracked steps to `pending`. Use `step-status`
to complete those steps, including ones owned by earlier stages.
The `parts` → `rigging` boundary still needs the Parts check report for the
recorded assembled tree. A project with earlier replay advances continues
forward from the stage those advances recorded. Numbered records still
report the first unfinished stage as `effective_stage` while re-approval is
pending.

The writer runs the same complete candidate check before writing. Any refusal
leaves `project.json` byte-identical. After an accepted post is bounced,
`next` offers `amend direction-review` to record the owner's artifact change.

### The parts are reviewed before rigging

In `parts`, record the checked parts and prepare a structure snapshot. Use
Review to inspect the output when useful. If the owner signs off in chat, relay
their words against `current.parts` with the retained `parts-review` identity.
`advance rigging` requires the Parts check report. The signoff is optional.

```sh
rig-create structure-snapshot <dir>
rig-create signoff parts-review <dir> --by <owner> --owner-chat <words file> \
  --said-at <ISO> --relayed-by <operator>
```

The relay binds `target: { subject: "current.parts", record_sha256,
files_sha256 }` and `structure: { path, sha256 }`. The record hash covers the
full current parts entry with recursively sorted keys. The output-set hash
checks the recorded inventory against disk. `--structure-file` can select a
retained custom snapshot. The default is
`evidence/structure/current-parts/<record_sha256>.json` from `structure-snapshot`.
The owner's relayed words supply the authority for this target. Replacing the
parts makes the old approval stale. Prepare a new snapshot and relay a
replacement signoff if the owner gives one.

Numbered parts verdict writers (`parts-review`, `signoff parts-review --draft`,
and `signoff parts-review` on a numbered project without `current`) are retired
(`NUMBERED_WRITER_REMOVED`, exit 2), and `job open --draft <id>` opens drafts
view-only (`subjects: []`). `check` continues to validate stored numbered
`parts-verdict` receipts in `review_acts[]` (both `act@2` UI receipts and
`rig-create/parts-verdict-cli@1` CLI receipts at `evidence/review-reads/<sha256>.json`)
and stored `parts-review` sign-offs (`draft_id`, `structure`, `evidence`),
including `<a id="signing-amended-parts-at-rigging"></a>` historical signatures
recorded after a changed-parts draft amendment at `rigging`. To continue a
numbered project on the current path, adopt or record `current.parts`, prepare
`structure-snapshot`, and relay any owner chat sign-off against `current.parts`.

The following numbered draft and verdict workflow describes historical records.

A defect in the parts — a part with nothing painted under its occluder, a
boundary between two parts nobody composed — is cheapest to fix before a bone
is placed on it. Found at `rig-review`, every build in between was spent on
parts that were already wrong, and the fix goes back through the split and
every step after it. So the steps that make the parts (`seethrough`,
`assemble`) run in their own stage, `parts`, and a person looks at the
assembled parts before `rigging` starts.

- **`parts` ends on its bar**: the parts check's gates pass on the assembled
  parts, recorded as `assemble`'s bar met (`status: "done"`). Coverage under
  occluders joins this bar from rig-c/parts#998 once it ships; until then the
  bar is the parts check as it is. The move to `parts-review` binds
  the passing `rig-parts check-parts` report for the assembled parts
  (`advances[].parts_check`, § Recording forward progress); its HOLE lines
  reach the person at `parts-review` and are recorded on the move.
- **`parts-review` ends on a human sign-off**, `{ "stage": "parts-review",
  "checkpoint": null }`, given in rig-review's parts view. Rigging does not
  wait for it (#981). An agent's entry does not count.
- **The sign-off carries the verdict it rests on**: `"evidence": { "kind":
  "parts-verdict", "path": "<retained evidence>", "sha256": "<its sha256>" }`.
  Current signatures bind the immutable response retained by `parts-review`,
  selected from the draft's receipt ledger, rather than a review-saved file
  passed on the command line. Approved UI ingestion also writes this signature.
  Retained approval, source freshness and draft membership are checked before
  writing. A pre-contract saved-file signature without a recorded receipt gets
  a `PARTS_VERDICT_FILE_LEGACY` warning. A current signature without a receipt
  gets `PARTS_VERDICT_RECEIPT_REQUIRED`. A part added, removed or repainted
  requires a new owner review.
  The latest `parts-review` sign-off is the one read. **The parts themselves
  must be on disk to rig**: on a fresh clone, re-assemble them before rigging
  continues. The verdict gates rigging only until a rig version is accepted at
  `rig-review`: from then on it is not read, and a part changed after that is a
  new rig version, refused as `RIG_VERSION_UNACCEPTED` until it is reviewed.

  The CLI receipt reader validates the retained parts response and refuses an
  unsupported schema with `PARTS_REVIEW_CLI_INVALID`. Finalized Review acts
  use the parts-verdict act reader. Both routes bind the response to the
  reviewed draft before returning its `parts.json` path.

  **Fields added by `/2`.** The schema-final review writer at
  [`07c07d254725c97cfc63aa7b028cb8ef8ccf9045`](https://github.com/rig-c/review/blob/07c07d254725c97cfc63aa7b028cb8ef8ccf9045/src/parts-view.ts)
  adds `comments[]`; its complete nested shape comes from
  [`PartsComment`](https://github.com/rig-c/review/blob/07c07d254725c97cfc63aa7b028cb8ef8ccf9045/src/parts-comment.ts).
  All fields below are explicitly ignored **for create's gate**, retained
  unchanged in the verdict file and covered by `evidence.sha256`. create
  neither copies nor rewrites them into `project.json`, and does not open crop
  paths or require the review machine's crop state. Review owns comment
  validation and crop generation; an approved verdict may include comments.

  | New field paths | Why create does not interpret them |
  | --- | --- |
  | `comments` (including an empty list), `comments[].schema`, `.id`, `.summary` | Reviewer annotations, not a second approval status. The gate reads the producer's top-level `status`. |
  | `comments[].part`, `.imageHash`, `.sourceHash` | Comment-specific identities owned by review. The gate binds all original source bytes through `source.files[]` and `source.sha256`, regardless of comments. |
  | `comments[].imageRegion.{x,y,width,height}`, `.rigRegion.{x,y,width,height}` | Native and placed annotation coordinates; create consumes no region measurement and must not rederive it. |
  | `comments[].view.camera.zoom`, `.camera.center.{x,y}`, `.camera.viewport.{width,height}` | Primary viewport camera, used to replay the review view, not to approve parts. All camera paths in this row are under `comments[].view`. |
  | `comments[].view.cameraSync`, `.referenceCamera` (nullable), `.referenceCamera.zoom`, `.referenceCamera.center.{x,y}`, `.referenceCamera.viewport.{width,height}` | Reference viewport replay and synchronization; no camera consumer in this gate. |
  | `comments[].view.{background,alpha,footprints,mesh}` | Display toggles, not part outcomes or producer measurements. |
  | `comments[].crop.{path,sha256,width,height,png}` | Viewport crop metadata and inline PNG, owned by review; not the assembly source inventory. |
  | `comments[].nativeCrop` (nullable in the type), `.nativeCrop.{path,sha256,width,height}` | Review-generated native crop evidence, not a replacement for the original part image. create binds the original bytes without regenerating a crop. |

  `tests/fixtures/rig-review-parts-verdict-2/README.md` records the exact producer
  head and reproducible command. Its empty-comment and pointed-comment verdicts
  are unedited writer output. `tests/parts-verdict-v2.test.ts` checks that
  the CLI response reader decodes these `/2` fixtures and the `/1` fixture
  without changing their fields.

- **The project record carries an agent-authored whole-figure difference map**
  at `project.json.diff_map`, while the `parts-review` sign-off records only the
  person's approval (`draft_id`, `evidence`, `structure`, `verbatim`).
  Generate the report with the installed `rig-parts diff-components --out` on
  the assembled stack and the painting in the same native canvas, then record
  the agent's component classifications with `rig-create diff-classes`. create
  reads the report and binds its exact bytes by SHA-256.

  ```json
  "diff_map": {
    "by": "agent",
    "at": "2026-11-09T00:00:50.000Z",
    "report": { "path": "evidence/diff-components.json", "sha256": "<report sha256>" },
    "components": [ { "id": "<report component id>", "status": "in-painting", "why": "<what was observed>" } ]
  }
  ```

  This was the numbered review sequence on Create 1.27.x.

  ```sh
  rig-create diff-classes --diff-report evidence/diff-components.json --component 'p10-n3=in-painting:the painting contains this edge' --by agent
  rig-create advance parts-review --parts-check <report> --parts <assembled dir>
  rig-create job open --draft <id> --reviewer <reviewer> --role owner
  ```

  The `diff-classes` writer hashes the report and validates the entire map
  before recording anything (`by` must be `agent`, refused otherwise with
  `DIFF_MAP_NOT_AGENT`). Repeat `--component <id>=<status>:<why>` for every
  component. The first `=` and first following `:` separate fields, so `why` may
  contain colons. Every report id must appear exactly once, with no extra ids.
  Status is `in-painting`, `fixed` or `left`, and every status requires a
  nonempty `why`. For a large report, run `rig-create diff-classes --diff-report <path>`
  without `--triage-file`, `--component` or `--by` first: in read-only mode it
  prints JSON rows with deterministic ids, derived keys, member ids and counts,
  pixel-count ranges and uncovered-fraction ranges. Keys use the exact sorted
  border-part set and coverage band. Covered and uncovered bands have fractions
  0 and 1; mixed bands are [0,0.25), [0.25,0.50), [0.50,0.75), [0.75,1).
  This caps mixed spread below 0.25 without combining different border sets.
  create groups producer fields; it never measures image pixels.

  Supply `--triage-file triage.json` to `diff-classes --diff-report <path> --by agent`
  instead of component flags:
  `{"classes":{"<derived id>":{"status":"left","why":"covered edge observed in the painting"}},"components":{}}`.
  Each decision contains only status and why; the writer derives the key and full
  member list. A class reason must name at least one exact border part or its
  coverage band (for example `mixed:0.25-0.50`). Inspect the images before deciding.
  Components needing individual judgment can instead use the `components` map,
  keyed by report id with the same status/why fields. Do not overlap decisions.
  The file cannot be combined with component flags and requires a diff report.

  The optional `diff_map.classes` list retains `{id, key, status, why, members}`;
  each expanded component also retains `class_id`. Check re-derives each full
  class and requires disjoint members and identical expanded status and why.
  Per-component records remain compatible and do not acquire class requirements.

  A report with no components needs only `--diff-report <path> --by agent`. Its spec must be
  `rig-parts-diff-components/1` or `rig-parts-diff-components/2`, `definition.floor_px` at most 2 and
  `definition.threshold` at most 40. The stack is derived from the verdict's
  covered `parts.json`, resolved relative to that verdict (or the latest draft
  before sign-off). For its directory D, build writes `D/recomposite_rig.png`,
  while standalone assemble writes `D/../render/recomposite_rig.png` only when D
  is named `rig`. Exactly one candidate must exist and hash to the report's
  `stack.sha256`. Neither or both candidates refuse rigging. create never
  computes the map or runs the producer's `--verify`. This uses the latest
  sign-off and the same rigging gate and acceptance boundary as the parts
  verdict above. From `DIFF_MAP_SINCE` (2026-11-06T00:00:00Z), a missing map
  refuses writing the sign-off and rigging. An earlier sign-off without one gets
  only `DIFF_MAP_PREDATES`. From `DIFF_MAP_AGENT_SINCE` (2026-11-09T00:00:00Z),
  `signoff parts-review` refuses `--diff-report`, `--triage-file` and
  `--component` (`SIGNOFF_DIFF_MAP_REMOVED`), and a `parts-review` sign-off dated
  from that boundary carrying `diff_map` is refused (`SIGNOFF_DIFF_MAP_REMOVED`);
  an earlier `parts-review` sign-off carrying `diff_map` emits a
  `DIFF_MAP_ON_SIGNOFF_LEGACY` warning and its map is still checked in full.

  The frozen numbered example retains a synthetic report and stack with two
  listed components. Verify them and the bound record with
  `bun scripts/check-example-numbered.ts <fresh directory> --check`.
- **A project that passed `plan-approved` before these two stages existed**
  (its first `plan-approved` sign-off is dated before 2026-11-04, the
  `PARTS_REVIEW_SINCE` in `src/stages.ts`) is not given a sign-off nobody made.
  The check reports it as a warning naming the project
  (`PARTS_REVIEW_PREDATES_STAGE`): its parts were not reviewed before rigging.
  Its `assemble` checkpoint, signed then as `rigging`, still counts. The date
  is read from that sign-off because signing `plan-approved` is the dated,
  human act that moved the project past where the two stages now stand.

### The rig review

For current work, show the checked current rig with a fixed camera and collect any comments. The numbered verdict rules below apply to historical records.

The rig is accepted at `rig-review` by **one verdict on one version**: a
human `verdicts[]` entry with `"review": "rig-review"` and `"verdict":
"accepted"` on a `kind: "rig"` version. The `{ "stage": "rig-review" }`
sign-off moves the stage; the verdict names the version. They are the same
act and are written in the same turn (the sign-off has no version field
because the verdict already carries `by`, `at` and `verbatim` on the version
it is about — a second copy would be a second place for one decision).

Historical rig versions may include a **still-frame record** in their
`evidence[]`:

```json
{ "kind": "still", "path": "evidence/v2/still-frame.png", "sha256": "…", "camera": "fixed", "frame": 2, "what": "the rig at the fixed camera, posed 2 s into the loop" }
```

| Field | Holds |
| --- | --- |
| `kind` | `"still"` — what marks this entry as the rig review's frame; other evidence entries may leave `kind` out |
| `path`, `sha256` | the image under `evidence/v<N>/` and its 64-hex sha256 |
| `camera` | `"fixed"`: no camera move, no parallax, no post-production; any other value is not a still frame |
| `frame` | `"setup"` for the renderer's setup pose, or the time in seconds into the motion the rig is posed at. `0` is the motion's start, which is not the setup pose when the idle rests off it (a breath track whose `base` equals its `amp` passes through setup mid-loop) |
| `what` | what it shows, in words |

Historical rig verdict acts retained raw act bytes under `evidence/v<N>/` and
bound them in `review_acts` by SHA-256 (`rig-create review` is retired). Live
Review comments bind what the reviewer saw through their `saw[]` context, pin
and crop (`comment --from-review <actId>`). There is no picture of the accepted
pose.

**A rig changed after `rig-review`** is a new rig version, and the project is
back at `rig-review` for it: past that stage, the latest rig version must carry
its own acceptance (`RIG_VERSION_UNACCEPTED`). Once it is accepted, the post
version built on the old rig is redone on the new one — the current (latest)
post version naming an older accepted rig is refused (`POST_ON_SUPERSEDED_RIG`);
earlier post versions are history and are left as they are. This is a refusal,
not a warning: a direction review of a take built on a rig the user has since
replaced would accept something that no longer matches the rig.

### The hand-off to post-production

```
rig-create handoff [<project dir>] [--rig <n>] [--json]
```

From `motion` onward, `handoff` reads `current.rig` and verifies the recorded
files and input bindings. A stale
rig refuses with `OUTPUT_STALE`. Rebuild upstream outputs first, then run
`rig-create record rig --from <dir> --config <file>` with the rebuilt rig.
A rig step reset by an interview-answer amendment must reach `done` before
handoff. Until then, handoff refuses with `HANDOFF_RIG_STEP_PENDING`. A
motion-only amendment can keep a hash-clean rig while its motion and post
work are refreshed.

JSON includes `record`, `at` and `files`, with each project-relative path and
its sha256. Omit `--rig` on the current path. `next` offers handoff at
acceptance when the rig is ready.

Numbered post-production tooling uses this reader to find the latest accepted
rig version. It exits `0` and prints that version and its acceptance. The
result includes `still` when the rig has a well-formed historical still. It exits `1` with
`RIG_VERSION_UNACCEPTED` when there is no accepted rig or a newer rig awaits
review. With
`--rig <n>` it also refuses when `<n>` is not that version
(`POST_ON_UNACCEPTED_RIG`, `POST_ON_SUPERSEDED_RIG`). The `n` it prints is what
the post version's `rig_version` holds. It reads the record and writes nothing.

**When post is not passed.** If every recorded post item is *not applicable*
(for example, when a collection owns the composition), the current project can
advance from `motion` to `accepted`. Retained numbered records preserve the
`post-interview` signoff and the original move.

### Recording a replacement Parts set

Stage the directory produced by `rig-parts replace-parts` at
`outputs/parts.next/rig/` and run `rig-parts check-parts --parts
outputs/parts.next/rig --out outputs/parts.next/check`. Install the checked
set with the existing writer, passing the receipt path from the staged
manifest as a project-relative path.

```sh
rig-create record parts --from outputs/parts.next \
  --replacement-record outputs/parts.next/rig/.parts-replacements/<source-sha256>.json
```

The writer binds the replacement receipt and retains the prior Parts record as
history. It carries the former assembly config binding for structure snapshots
when that binding is available. The stage and interview answers stay recorded.
`next` asks for the rig and check against the replacement set, then rebuilds
dependent outputs in order.

### Adopting existing numbered outputs

Use `rig-create record <kind> [<dir>] --adopt [--json]` to bring a retained
output into `current.<kind>` when that entry is absent. The writer selects the
latest live rig version for parts, rig or motion, and the latest live post
version for direction. The selected version must bind the requested output.
`adopted: { version }` names that source, and the complete kind-specific
inventory must match its retained paths, SHA-256 hashes and any declared byte
counts. The command writes metadata to `project.json` and leaves the numbered
records and their files in place.

The adopted `built_from` list can be incomplete. It omits inputs that the
source version did not bind, so staleness checks cover the dependencies on
record. The writer includes `run` and `report` when the numbered inventory
binds the corresponding receipts. It marks rebuild arguments unrecorded
for adopted rig and motion, and omits `rebuild` for adopted parts and direction.
Rebuild into the normal producer staging folder, such as
`outputs/rig.next/`, and use `record <kind> --from …` with the kind's usual
options when you need a canonical output. This replaces the adopted entry
for that kind with a producer-backed entry under `outputs/<kind>/`.

Use the current writers for new work. An existing numbered project can adopt its retained outputs or finish with the last numbered-writer release, Create 1.27.0. Historical readers still resolve
numbered rigs, scenes and posts through their retained bindings. Current
consumers that require canonical inputs, such as the current scene writer,
use the recorded files under `outputs/<kind>/`. See
[Current-output checks](CHECKS.md#current-outputs-record-parts-record-rig-record-motion-record-direction).

### Recording current motion and direction

In `motion`, build, check and record the rig. Render the recorded rig into
`outputs/motion.next` and record the result:

```text
rig-create record motion --from outputs/motion.next
```

With the rig bound and the motion record fresh, run `rig-create advance direction`.
If using Review, share the recorded rig's link once in chat at the handoff.
After entering `direction`, propose the direction plan, register the background
inputs and ask for the single `post_composition` choice in chat. Show the camera
and take length for each option, then relay the owner's pick.

The current worked example follows the pick from the
[`post_composition` option set](../templates/example-current/evidence/interview/post_composition.json)
through the [Parts compose scene](../templates/example-current/specs/direction/compose-scene.json)
and [direction intent](../templates/example-current/specs/direction/intent.json)
to the [written direction spec](../templates/example-current/specs/direction/direction.json).

For looping motion and direction exports, the project spec may declare a seam budget.
Use this starting value in `specs/motion/loop-seam.json` and adjust it to suit the take.

```json
{
  "channel_delta": 8,
  "pixels_above": 0,
  "warmup_cap": 12
}
```

The budget allows at most `pixels_above` pixels whose largest absolute RGBA
channel difference is strictly greater than `channel_delta`. Core searches from
zero warm-up loops through `warmup_cap` inclusive. With a budget, `next` adds
`--loop-seam-bar 8,0 --loop-seam-cap 12` (using the declared numbers) to
Core's motion render and Parts' direction compose. Use Core 3.11.0 and Parts
2.62.0 or newer. A successful producer exit can leave the seam unmeasured,
so retain the producer report with the export.

`record motion` binds each reported seam and its endpoint files by SHA-256 in
`current.motion.files`. `record direction` binds Parts' `check/check.json`,
which carries the Core verdict under `loop_seam`, and the retained composed
idle endpoints. Both writers require a matching judged report when a budget
is declared. From the contract date in [CHECKS.md](CHECKS.md), `check` refuses
missing or unjudged evidence for recorded outputs with a declared budget.
Earlier records get a warning. An invalid report or a verdict over its bar
refuses at any date. Use Core's `--loop-seam` for an observation without a
verdict when no budget is declared. The [current-path example](../templates/example-current/)
includes the starting budget and both producer reports.

After relaying a concrete `post_composition` pick, run
`rig-create scene write --from-composition [<dir>]`, as shown by `next`.
It checks the recorded pick against its bound option set and quotes the
entire recorded `owner_words` in the direction citation. For a fixed camera,
the writer derives the Parts scene from `value.compose`. For a keyed camera,
it binds the byte-identical `camera_scene` file used by the option. It seals
`scene.json` and `direction.json` together with the derived inputs. The
derived scene and intent filenames include their SHA-256 under
`specs/direction/`, so a new pick can reuse matching bytes or keep both
versions when they differ.

Run `next` to get the Parts compose command. It stages the recorded
character build as needed. After Parts succeeds, `next` gives the
`record direction` command. If Parts reports
`SCENE_CHARACTER_INSIDE_CANVAS` on a fixed option previewed with clipping,
rerun `scene write --from-composition --canvas-clip` and follow `next`.
A keyed scene already carries the clipping declaration from its preview.

For the hand-written route, author `specs/direction/compose-scene.json` as a Parts `spine-parts-scene/1`
with one character, named plates and an explicit idle animation. The
character build and plate image paths are relative to the Parts scene.
For split Parts and rig outputs, point `characters[0].build` at a separate
staging folder inside the project, such as `../../outputs/compose-character`.
The writer assembles that folder from the recorded Parts and rig files.
If `outputs/rig` already has the combined Parts compose layout, point the
character there and the writer verifies it in place. Register plate bytes
as inputs or through the prepared-input chain.

Copy the picked `compose.character.offset` directly to `characters[0].offset`.
The [Parts compose contract][parts-compose] places the character's stage
top-left corner at `[x, y]` in canvas pixels, measured from the canvas's
top-left. Positive x moves right, positive y moves down and negative y moves
up. For example, `[0, 60]` places the character 60 pixels below `[0, 0]`.

Put exactly `{take:{duration,loop:true},citations:{composition}}`
in `specs/direction/intent.json`. An existing intent at that path keeps the
manual writer moves available. Duration must be positive and finite and
match the picked candidate, the Parts scene's idle and the compiled idle.
For a fixed camera the candidate uses the composition's explicit idle duration,
the common track end, or the recorded rig idle duration in that order.
A keyed candidate uses the idle duration of its bound camera scene.
When tracks are present, match their common end unless the take declares
`repeats.idle` as described below. Cite the owner’s `post_composition` chat
choice and copy its canvas, plates, order, character placement and idle tracks
into the Parts scene. Use `post_composition` as the `guide` and the sole entry
in `asks`, with the exact relayed owner words or retained choice text as the
`quote`. Follow `next` for the required
Direction work rows. Existing three-citation documents keep their original
evidence and validation.

```text
rig-create scene write . --compose-scene specs/direction/compose-scene.json
rig-create direction write . --file specs/direction/intent.json
rig-create scene stage-compose . --compose-scene specs/direction/compose-scene.json
rig-parts compose --scene specs/direction/compose-scene.json --out outputs/direction.next
rig-create record direction --from outputs/direction.next --direction specs/direction/direction.json
```

`scene write` seals the current rig model, idle frame manifest, motion
output-set hash and Parts scene in `specs/direction/scene.json`
(`rig-create/scene@2`). `direction write` writes
`specs/direction/direction.json` (`rig-create/direction@4`) with the rig and
scene bindings, take and citations. `record direction` validates the staged
compose evidence and binds the producer's `compose-run.json` and
`check/check.json` in `current.direction`. Its `built_from` retains the
`outputs/motion` output-set hash, so changing a frame PNG makes direction
stale even if `frames.json` stays the same.

Each unnumbered spec writer commits its generated spec and bound input files.
The composition writer commits both specs in one step. Any unrelated staged
`project.json` bytes stay staged.

After recording direction, complete its work rows and run
`rig-create interview --check <dir> --json`. Then run `rig-create advance accepted`
when `next` offers it. Relay any actual owner signoff against `current.direction`
with `signoff direction-review`. Acceptance does not wait for a signoff.

### Physics clips in current direction

Use the physics-only clips listed by `rig-create next` and the
[Parts physics clips and scene repeats contract][parts-physics]. Author
`post_composition` options with the following fields. The composition's
`character` has shape `{offset, scale?, with_idle?, idle_repeats?}`.
Optional `idle: {duration}` and `repeats: {idle}` are closed objects.
For an off option with a retained refusal, add Create's
`character.with_idle_refused` map as described in
[INTERVIEW.md](INTERVIEW.md#wind-in-composition-options). Create keeps that
map in the option and passes only the Parts fields to the scene.

| `value.compose` field | Parts scene field | What to copy |
| --- | --- | --- |
| `character.with_idle["<clip>"]` | `characters[0].with_idle["<clip>"]` | For a playing clip, copy the `with_idle.<clip>` count from Parts' `SCENE_WITH_IDLE_DURATION` advice. Use `false` to leave the clip off. Declare exactly the clips named by Parts. |
| `character.idle_repeats` | `characters[0].idle_repeats` | Copy the advised `idle_repeats` count when it is at least 2. |
| `idle.duration` | `animations.idle.duration` | Copy the literal take length from the Parts advice without rounding. Required with `character.idle_repeats`. |
| `repeats.idle` | `repeats.idle` | If Parts requires a scene repeat, take its value from the Parts repeat refusal for `scene.repeats.idle`, which names the scene idle duration and the camera's terminal key. Requires `character.idle_repeats`. |

For a `wind` clip, Parts advice that gives `idle_repeats: 9`,
`with_idle.wind: 5` and a 30-second take maps to
`character.idle_repeats: 9`, `character.with_idle.wind: 5` and
`idle.duration: 30`. The Parts report retains the character's source idle period.

Run `candidate open` as shown by `next` to preview each option with its own
wind declarations. The preview keeps those declarations when retrying
`SCENE_CHARACTER_CLIP_UNUSED`. If Parts reports “No pair within 10,000 copies”, offer the
owner the off option with the retained refusal, or propose a rig-stage retime.
A retime rebuilds the rig and goes through the owner's rig step again. Bring
the choice to the owner before proceeding.

The Parts report records the source period as `characters[0].idle_duration`.
The take duration equals the one shown for the picked composition. It also
equals the compiled model's idle duration and the report's top-level
`idle_duration`. The report's
character `with_idle` and `idle_repeats`, and its top-level `repeats`, must
match the composition. A bound `camera_scene` must carry the same fields.
When `repeats.idle` is present, Parts checks the camera track end through
`SCENE_REPEAT_DURATION` and `SCENE_CAMERA_TRACK`.

To compare a composed take with physics on and off, render the physics-on
reference first and pass `--viewport-from <on-render>` to the `--physics off`
render:

```sh
bunx --no-install rigc render --candidate outputs/direction/check/build --animation idle --fps 12 --out scratch/physics-on
bunx --no-install rigc render --candidate outputs/direction/check/build --animation idle --fps 12 --physics off --viewport-from scratch/physics-on --out scratch/physics-off
```

Without `--viewport-from`, the on and off renders get different fitted boxes and
cannot be compared pixel for pixel.

An unfinished current-path rig, motion or direction step can opt in to a
typed Parts visible-sway bar with `plan bar-amend --rule-file <json>` alongside
the operator, reason, owner quote and bar wording. Its fields are `spec`
(`rig-parts-visible-sway/1`), `metric` (`peak_to_peak_tip_minus_root_x`),
`unit` (`output_px`), `comparator` (`gte`), `threshold_px` (strictly above
0.5), and `subject` with `part`, `slot`, `attachment` and optional
`character`. Parts check must supply a PASS on that exact subject and
threshold in the bound report. A measured reading appears with its value
and threshold in acceptance and handoff. A SKIP carries the producer's
reason as unmeasured.

The owner's rule stays with the step id until the owner's words replace or
withdraw it. `plan revise` and `plan replace` carry it to the step's new
generation and print the rule they carried. To replace it, run
`plan bar-amend <id> --supersedes <step>:<sha256>:<generation>:<at> --rule-file <json>`
with the owner's words. To withdraw it, use `--withdraw` in place of
`--rule-file`. A revise or replace that leaves the step on an output whose
Parts check does not read the rule's subject is refused, and so is a
remove of the step. The acceptance record lists every owner rule in
`owner_rules`. An active rule shows its outcome. A replaced rule names the
entry that replaced it. A withdrawn rule cites the owner's words.

[parts-compose]: https://github.com/rig-c/parts/blob/v2.77.0/docs/AUTHORING.md#composing-several-characters-compose-issue-74
[parts-physics]: https://github.com/rig-c/parts/blob/v2.77.0/docs/AUTHORING.md#physics-clips-and-scene-repeats-issue-1615

### Split approval is a plan checkpoint

Historical checkpoint records. Current steps use the producer readings and optional chat feedback.

The split — which parts the painting becomes — is the decision most often sent
back, so it is shown to the user as a labelled image before the rest of the rig
is built. It is a **checkpoint on the `assemble` step**, not a stage of its own:
a stage and a checkpoint are the same act (a human signature before the next
piece of work runs), so keeping both would record one approval in two places,
and the plan lets the user stop at any waypoint, not only the split. The split's
data (proposal image under `evidence/split/`, parts, labels) lives in `split`;
its approval is the `signoffs[]` entry with `"stage": "parts", "checkpoint": "assemble"`. This checkpoint has no
default: the user turns it on or off, or delegates it, like every other.

### Generated split captions

```sh
rig-create split-captions [<project dir|project.json>] [--config <file>]
```

The command prints `rig-create/split-captions@0` JSON to stdout. A directory
uses its `project.json`, and the default is the current directory. Config
paths are relative to the project record's directory, defaulting to
`config.json`. Redirect the result into the proposal's evidence directory.

`inputs` records the project and config paths and SHA-256 of their exact bytes.
`config[]` carries each top-level setting's `path`, structured `value` and
machine-generated `text` (`path = JSON(value)`), including the assembly scale,
plan, limb routes and bone bindings. `parts[]` preserves `split.parts` order
and carries each `name`, `label` and generated `text` (`JSON(name) = JSON(label)`).
A sheet renderer can use those strings directly. Every caption comes from the
input data. Config annotations (`note`, `*_note`, `x-*`) are omitted, preserving
exact-name map keys, including limb names, turn depth part names and depth
source-layer names. `split.parts.note` is excluded.

The installed parts parser validates complete rig configs through its full
config door, and incomplete configs through its early `assemble` door, which
checks the split's settings and reads bones with declared limbs. The output
records declarations. Pixel assembly, rendered scale and motion acceptance
require their own evidence. Exit 1 names an unreadable or malformed input,
unknown project schema, malformed or duplicate split name, invalid label, or
parts config refusal. Usage errors exit 2. Refusals produce no caption stdout.

The worked list is [example-split/captions.json](../templates/example-numbered/example-split/captions.json).
It retains the captions produced from the frozen numbered record and a
synthetic config. Read the captions with

```sh
bun src/cli.ts split-captions templates/example-numbered/example-project.json --config example-split/config.json
```

[example-split/config.json](../templates/example-numbered/example-split/config.json) supplies
synthetic config bytes because the filled record's historical config paths
have no corresponding files. Its scale, coordinates, source tags, bindings and
empty motion tracks are test inputs. The painting, split layers and rig output
remain unverified by this caption fixture.

## The plan

The owner-facing [step plans](INTERVIEW.md#step-plans) are Markdown files
bound by `interview.step_plans[]`. The executable work rows below live in
`project.json` under `plan.steps[]`. Use `next` to see which rows are needed
and write them with the plan writers. The example retains a historical
checkpoint answer.

```json
"plan": {
  "drafted_by": "agent",
  "drafted_at": "2026-11-10T15:30:00Z",
  "steps": [
    {
      "id": "assemble",
      "phase": "rig",
      "order": 2,
      "does": "Turn layers into parts, in draw order; propose the split as an image, one label per part",
      "produces": "config assemble; split.proposal_image, split.parts[]",
      "rests_on": ["assemble", "constraints"],
      "bar": "Every part the assemble guide names exists; every part has one label; the setup-pose recomposite matches the painting",
      "checkpoint_proposed": true,
      "checkpoint": { "delegated": false, "by": "user", "at": "2026-11-10T16:00:00Z", "verbatim": "yes, show me", "value": true },
      "status": "pending"
    }
  ],
  "replaced": [
    {
      "step": {
        "id": "camera",
        "phase": "post",
        "order": 1,
        "does": "Keep a fixed frame.",
        "produces": "A fixed camera track.",
        "rests_on": ["camera_depth"],
        "bar": "The approved rig stays within the frame.",
        "checkpoint_proposed": false,
        "checkpoint": null,
        "status": "pending"
      },
      "sha256": "1f42b6a62120e479ea30aeb08244d5c35b8b4c3ec803f079489047d9e8f4bd61",
      "action": "removed",
      "at": "2026-11-10T15:30:00Z",
      "by": "agent"
    }
  ]
}
```

Draft steps with `rig-create plan add|revise|remove|replace <id> [<project dir>]
--by <drafter>`. Its `--help` lists their field flags. Draft dates follow the
existing [phase-date contract](#explicit-adoption-of-the-split-interview),
using both previous and resulting approval ownership on revision, with
`drafted_by` updated only alongside `drafted_at`. Add and revise also stamp
the current step's `drafted_at` for chronology, outside the signed step hash.
Owner approval binds the displayed step definition, and draft chronology is
checked only while the step lacks a live covering stage signoff, including
when a reopen or amendment lapses that signoff.
Record the answer first, then revise any earlier step that rests on it. Use
the current guide's recorded `at`, regardless of the owner-chat `said_at`.
If the existing definition still fits, use `plan revise <id> --by <drafter>
--reason <why it still fits>` to record that review. Every write refuses
additional checker findings counted by code and path before changing the file.
Existing live signature bindings may need a recorded amendment when replanning historical work. To replace a row, use `plan replace <id>` with the same phase and the fields required by `plan add`. It removes the
old step and adds the new definition in one write, checked once on the final
state, so a step another rule requires (such as the depth `turn` step) is never
missing in between. Historical reopens still qualify under their original
stage rules. Revise/remove/replace append the full previous step
to optional `replaced[]`, with its existing `stepHash`, action, ISO date and
drafter. A revision also records its reason. Entries retain write order, nondecreasing dates and unique
`step.id` / `at` identities. Historical signatures may resolve hashes and
checkpoints against history. Live approvals bind current steps.

- **Rig steps follow the waypoints**: one step per waypoint the plan passes, in
  pipeline order, with the step's `id` equal to the waypoint's. **Post steps**
  (`phase: "post"`) are added in `direction`, one per post item passed.
- **`rests_on` names the answers a step is built on** — waypoint ids, framing
  ids (`rig_type`, `reference`) or post item ids; at least one. A step no answer
  covers is not allowed: ask for the sentence first
  ([INTERVIEW.md § Questions outside this set](INTERVIEW.md#questions-outside-this-set)).
  A step resting on a delegation is legal; the delegation is read from the
  guide, not restated here.
- **Historical checkpoints** retain the original `checkpoint_proposed` and
  `checkpoint` values, including the owner's words and any delegation. New plan
  rows omit those fields.
- **`bar`** is what *done* is measured by for that step, written before the
  step runs. A sentence that names a part, effect or extent is a bar line
  ([INTERVIEW.md § Direction and exact words](INTERVIEW.md#direction-and-exact-words)).
- **Compact rows** omit `status` when written. Completion comes from the
  verified current output bindings. Any previously stored `status` still
  validates. Changes in a guide can require rebuilding the outputs that use it.
- **Explicitly tracked rows** record `status` as `pending`, `in-progress`
  or `done`. Older histories may also contain an `at-checkpoint` hop.
  Record evidence before marking completion.
- **Provenance**: each version built from a config records, per config
  section, the guide sentence or delegation each entry follows
  (`versions[].provenance`, [INTERVIEW.md § Provenance](INTERVIEW.md#provenance-every-config-section-cites-its-guide)).
  An entry with no citation is removed or cited before the version is shown.

## Recording a sign-off

A signoff on a current output is optional. If the owner gives one in chat, relay the exact words to the current target. Keep older signatures as history.

```sh
rig-create signoff <stage> --by <owner> --owner-chat <words file> --said-at <ISO date> --relayed-by <operator> [<project dir>] [--json]
rig-create signoff <stage> --by <who> [--steps <id,id,...>] [--verbatim-file <file>] [<project dir>] [--json]
```

The `signoff` command appends `signoffs[]` and leaves `project.stage` unchanged. `at`
comes from the clock. There is no `--at` option. The user's UTF-8 words come
from the file, or stdin when omitted or `-`, preserving BOM, spaces, CRLFs and
final newlines. Invalid UTF-8 is refused because a JSON string cannot retain
its original bytes.

`signoff --from-review` (with or without `--checkpoint`) is retired and refuses
with `SIGNOFF_FROM_REVIEW_REMOVED` (exit 2) before reading or writing
`project.json`. `--version`, `--draft`, and `signoff parts-review|rig-review|direction-review`
on a numbered project without `current` are retired and refuse with
`NUMBERED_WRITER_REMOVED` (exit 2). `check` continues to validate historical
`signoff`, `checkpoint` and `parts-verdict` receipts already recorded in
`project.json.review_acts` and `signoffs[]` (including plan-bound `source.plan`
step hashes and version-bound `source.selector` targets).

For new-order `plan-approved`, coverage is the parts steps; `rigging-interview` covers the remaining rig steps. Legacy `plan-approved` covers every rig step. For `post-interview`, it is
every post step. `--steps` narrows coverage within that phase and stores the
covered ids in `steps[]`. Checkpoint signing via `--checkpoint` was retired in
3.0.0. `check` still validates stored checkpoint signoffs.
Stored execution checkpoint signatures (with a checkpoint step id instead
of `steps` or `step_hashes`) remain readable.

On `current.parts`, `signoff parts-review` requires `--owner-chat` and binds the
retained structure snapshot (`structure-snapshot`). The removed `--evidence`
flag refuses before writing.

Only `plan-approved`, `rigging-interview` and `post-interview` accept `--steps`. Stage movement
remains a separate act read by the check.

Each plan signature records `step_hashes`, mapping covered step ids to
SHA-256 of UTF-8 JSON with object keys recursively sorted and array order
preserved. A new plan step binds `id`, `phase`, `order`, `does`, `produces`,
`rests_on` and `bar`. Older rows also bind their original
`checkpoint_proposed` and `checkpoint` when present. Absent fields,
`status` and other fields are excluded. The shared implementation is
`src/step-hash.ts`.

The four answer approvals (`interview`, `plan-approved`, `rigging-interview`,
`post-interview`) also record `answer_hashes`, mapping item ids to SHA-256 of
UTF-8 `JSON.stringify(sorted({ raw, resolved }))`: the local answer object
and the answer resolved through collection inheritance (or null). Object keys
are recursively sorted; array order is preserved. Both objects exclude
`history`, `prompts`, `config`, `text`, `source` and `required_for`.
The interview approves answers and delegations without `agent_decision`; plan
approvals also bind the decisions their covered steps rest on.
The writer captures every currently answered interview item, or the union of
`rests_on` in its covered steps; an unanswered step basis refuses the write.
An honestly empty set records `{}`. When every post item is N/A and there are
no post steps, the user still signs post-interview with `steps: []` and bindings
for every N/A post answer. Interview completeness requires a map,
without comparing its keys to today's answered items or their dates.
The latest live interview signature replaces the whole earlier interview map,
so omitted unanswered items lose approval and earlier interview bindings are superseded.
Plan-stage signatures supersede earlier bindings per item within the same stage,
while completeness still follows each signature's own covered steps.
Only live approvals are checked, using the same reopen and amendment liveness
as other approvals. On the current path, the reader checks the answer or plan
that the recorded history shows at signing. Numbered records read the current
binding. A missing bound item or a digest that differs from the expected
revision refuses `SIGNOFF_ANSWERS_STALE`. An absent or incomplete map refuses
`SIGNOFF_ANSWERS_MISSING` from `SIGNOFF_ANSWERS_SINCE = 2026-11-06T00:00:00Z`,
and earlier signatures receive one `SIGNOFF_ANSWERS_MISSING_LEGACY` warning.
These bindings do not preserve stage approvals during amendments: G2 lapse
behavior remains until G8 is implemented. Only the per-step rule above keeps
an unrelated step's approval.


`rig-create review` is retired (`NUMBERED_WRITER_REMOVED`, exit 2). Stored
`versions[].verdicts[]` entries record `verbatim`, `at`, and a non-`agent`
`by` (case-insensitively), and stored `answers_feedback` entries identify an
existing verdict of an earlier version without duplicates.

## Versions

Historical numbered records. New builds use the current output layout above.

Amendments and historical reopens preserve every version and verdict. Numbered
`versions[]` entries are read-only history; new builds record into `current`
through `record parts`, `record rig`, `record motion` and `record direction`.

For migration of a retained human bounce on a numbered post adopted into `current.direction`,
`next` reads check's `FEEDBACK_OPEN` finding and names the rebuild route.
For each open numbered direction-review verdict, `record direction --from`
requires either `--answers-feedback <version>:<verdict-index>` or
`--leaves-feedback '<version>:<verdict-index>=<owner|agent>:<reason>'`.
The first option records an answer to the whole verdict in
`current.direction.answers_feedback`. The second records the remaining issue in
`current.direction.leaves_feedback` as `{version, verdict, next, reason}`. Use
it when the take addresses only part of the verdict. Write the reason in the
owner's language. The leave value splits at the first `=` and the first `:`
after it. The rest is the agent's verbatim reason, up to 300 characters.
Check keeps a left verdict open. Next names who acts and relays the agent's
reason without routing straight back to compose. `advance accepted` needs no
approval. It refuses while an existing direction verdict remains open, until
a take answers the verdict or the owner withdraws it in chat.
In stored numbered `versions[]`, `answers_feedback` entries name an earlier
human bounced verdict at most once (without the needed entries check reports
`FEEDBACK_UNANSWERED`), while earlier verdict-appended references retain their
historical target rule (any existing verdict on an earlier version). No stage or
human approval is supplied by answering feedback.

A rig version's provenance config, review package and accepted parts must identify the same build.

Every build shown to anyone is a `versions[]` entry, numbered in order across
both kinds:

| Field | Holds |
| --- | --- |
| `n` | the version number, `1, 2, …` |
| `original_n` | on pre-interview versions only, the unchanged source id as a number, string or `null`; non-null ids are unique |
| `config_lost` | on pre-interview versions only, `{ note, source }` with nonempty strings when the build config did not survive; cannot accompany `provenance.config` or authorize post work |
| `outputs_lost` | on pre-interview versions only, `{ note, source, recorded? }` with nonempty strings and missing `recorded: [{ path, sha256 }]` bindings disjoint from surviving `outputs` (or `{ note, source }` beside `outputs: []`) when frozen outputs did not survive; cannot authorize post work |
| `kind` | `rig` or `post` |
| `rig_version` | for a post version, the `n` of the accepted rig it is built on (accepted before the post version's `at`); `null` for a rig version |
| `at`, `built_by`, `built_with` | when, which agent or tool, and the package versions used (`{ "@rig-c/parts": "…", "@rig-c/core": "…" }`) |
| `review_origin` | null for a build made without review feedback, otherwise the applied-round record below |
| `answers_feedback` | the verdicts this version answers: `[{ "version", "verdict" }]` (version number and index into its `verdicts[]`); empty for a first version |
| `changed` | what changed from the previous version of the same kind, in a sentence |
| `outputs` | `outputs/v<N>/` files with sha256 and size, frozen when shown |
| `evidence` | `evidence/v<N>/` files with sha256 and what each shows; historical rig versions may include a still-frame record (`kind: "still"`, `camera: "fixed"`, `frame`) |
| `provenance` | the config this version was built from and, per section, its citations |
| `verdicts` | what people said: `by`, `at`, `review`, `verdict` (`accepted`, `bounced`, `provisional`), `verbatim`, `source`, `on_items[]` |

A provenance citation may add `asks: ["<ask id>", …]`, naming the
canonical asks its guide records in `answer.asks`. For example,
`{ "entry": "torso", "guide": "meshes", "asks": ["bend"], "quote": "The coat is one piece" }`
cites the user-answered bend ask. A delegated density citation uses
`{ "entry": "density", "guide": "meshes", "asks": ["density"], "delegated": true }`
and needs that answer's decided `agent_decision`. Each named ask's coverage
and supporting quote or decision must come from the same answer, including
answers preserved in history. A user ask requires a quote and cannot be
claimed as delegated. Missing ids on a guide with per-ask coverage warn.

A verdict item with `answer_was: "delegated"` may add `ask: "<ask id>"`.
The ask must be recorded as delegated in a current or historical answer.
Stored 1.x verdicts wrote at most one optional `ask` per named item for
delegated feedback. Missing it on a guide with per-ask coverage warns.
Guides without per-ask coverage gain no finding when these fields are absent.

`provisional` is a verdict given before the person has seen everything they
want to see — it holds a place and is replaced, never a basis for moving a
stage.

### Registering a frozen rig build

Historical registration details for already recorded numbered builds.

`rig-create rig-version` (including its `adapter` and `--preflight` modes) is
retired (`NUMBERED_WRITER_REMOVED`, exit 2). Record new rig and motion builds
on the current path with `rig-create record rig --from <dir> --config <file>`
and `rig-create record motion --from <dir>`. `interview --check` continues to
validate stored `versions[]` entries that carry `registration` (`frozen-rig/1`)
read-only under the rules below.

In a stored `frozen-rig/1` entry, build, registration and acceptance carry
separate dates. Retained files live under `evidence/v<N>/registration/` and bind
their exact bytes by SHA-256, including any path adapter, lockfile, check report,
producer run stamps and cited date record. For a visible busy-ground config,
the config-relative requirements must declare `setup_painting.figure_mask` with
a path and lowercase SHA-256, verified against the retained mask bytes and
evidence.

`registration.toolchain` records the kind (`bun-lock` or `npm-lock-v3`) and
the retained source (`{path,sha256,bytes}`), reading the exact resolved Parts
and Core versions into `built_with` (Bun registry entries for both packages must
include integrity). Parts `rig` and `assemble` write a `rig-run/1` stamp
(parts#1165), and Core `build` writes a `rigc-run/1` stamp (core#1718); each
records the package version, run times and output hashes.

`registration.runs: [{spec,source:{path,sha256,bytes}}]` binds at most one
producer `run.json` per spec beside `registration.toolchain`. The dispatcher in
spec beside `--toolchain-lock`, recorded in the order given as
`registration.runs: [{spec,source:{path,sha256,bytes}}]`. The dispatcher in
`src/run-record.ts` accepts `rig-run/1` (`@rig-c/parts` `rig` or `assemble`) and
`rigc-run/1` (`@rig-c/core` or its `rig-c` alias, `build`, with required `rig` and `motion` input roles and
optional `manifest` and `cuts` sorted in that role order and UTF-16 code-unit
path order), validating only the published keys, key order and types without
re-running or recomputing producer measurements. `interview --check` re-reads
each bound record and refuses a byte/SHA-256 mismatch
(`RUN_RECORD_HASH_MISMATCH`), an unknown spec (`RUN_RECORD_SPEC_UNKNOWN`), a
missing or malformed input role (`RUN_RECORD_ROLE_INVALID`) or a malformed
shape (`RUN_RECORD_MALFORMED`). Lock-only `frozen-rig/1` versions without
`registration.runs` WARN before `RUN_RECORD_SINCE = 2026-11-08T00:00:00Z` (by
`registration.at`) and refuse from `RUN_RECORD_SINCE` onward under
`RUN_RECORD_REQUIRED`.

`at_source` is `{path,sha256,bytes,pointer}`. The nonempty RFC 6901 JSON pointer
selects an explicit UTC ISO timestamp ending `Z` or `+00:00`, including fractional
seconds. `at` preserves that exact string and `at_basis` is `"not-after"`.
The registrant declares that the build had finished by that cited instant.
The clock supplies `registration.at`. A cited bound at or before an amendment or historical reopen
covering `rig-review`, as of registration, refuses the write. A later bound is
admitted with its retained citation for review. An amendment or reopen after registration
preserves the historical record and the existing liveness rules supersede it.
Acceptance dates remain on verdicts written through the review and signoff flow.

The copied rig, motion and model use producer specs `rigc-rig/1`,
`rigc-motion/1` and `rigc-compiled/3`. The producer's compile document must
be a successful `build-report/1`. From `@rig-c/parts` 2.47.0, `rig-parts check`
writes it as `check/build-report.json` beside `check/build/`, so a build
registered from a Parts check passes that file to `--compile-report` and needs
no second `rigc build --report`. Idle
evidence is a public `rigc render` directory with `frames.json`, spec
`rigc-frames/1`, and an `idle` set. The writer binds that manifest and every
copied frame and diagnostic file. It preserves the producer's fps, viewport,
skin and preroll declarations, including optional-field absence. A directory
containing only images and a wrapper receipt needs a public producer re-render.

The copied output layout is `outputs/v<N>/out/parts.json`, `out/parts/`,
`out/rig/`, `out/check/build/` and `outputs/v<N>/idle/`. When the draft's
recorded parts folder comes from an assemble run and its original `run.json`
and all listed outputs verify, registration can also freeze that assemble
layout under `outputs/v<N>/plate-assemble/`. The receipt and its files keep
their original names and bytes. The manifest and figure mask, plus the
painting when declared, must match the version's `out/` copies. If the
version carries `plate-assemble/`, use
`--mask-from figure-mask:outputs/v<N>/plate-assemble/rig` with `rig-parts comfy plate`.
Every copied output
gets its actual `path`, `sha256` and `bytes` in `versions[].outputs`.
`registration.copied` records file and byte totals. Sources are rechecked after
copying, and the copy is byte-verified before registration. Historical
packaging materialized `derived/review/v<N>/` with the same config identity
checks as standalone `review_package` records.

The retained original config and adapter are bound as `registration.config_source`
and `registration.path_adapter`. Registrations using pointer adaptation declare
`registration.path_adapter.format` as `json-pointer/1`. Removing an adapter row
keeps that contract active. These registrations also bind the original
and runtime requirements as `registration.requirements_source` and
`registration.requirements`. Each absolute config value requires an exact
adapter row `{at:".section.field",before,after}`. In that row, `before`
names the frozen source and `after` matches the literal value in the source
config. The adapter command can generate this row when the absolute value
itself names the frozen source. Relative `config` or `requirements` asset
references use explicit
`{doc:"config"|"requirements",pointer,before,after}` rows (recorded in the
retained `path-adapter.json`). Requirements asset paths must be relative to
the requirements document. If the adapter command encounters an unmappable
input, it refuses before writing the output. The writer retains the original
`config` and `requirements` byte-identical, copies every referenced asset (`assemble.take`,
`assemble.editor_receipts`, `assemble.cuts`, `limbs`, `depth`,
`setup_painting.figure_mask` and `setup_painting.backdrop`) to literal
in-package paths (`no ..`, `no :`), verifies declared `sha256` digests before
copying, and checks that the runtime `config.json` and `requirements.json`
equal the retained sources after applying only the declared `path_adapter`
substitutions. Registrations without pointer adaptation retain their original
implicit take and editor-receipt relocation, permit unused legacy adapter rows
and do not require source-only relative assets or a backdrop that their writer
did not retain. Missing mappings, unlisted runtime differences, escaping
references, symlinks, hash mismatches and incompatible file or directory
collisions refuse. Identical file bytes may share a target, including an
explicit image inside a named plate directory. Producer
outputs retain their original bytes. Packaging relocates the config's and
requirements' named inputs without rerunning producer measurements.

Optional `--citations` reads an agent-authored map of the existing
`provenance.sections` shape. The writer retains that map and binds the adapted
config under `provenance.config`. Omission records an empty section map. The
writer runs the full check on the candidate record and refuses any refusal it
adds, so every applicable config section needs its citation at registration.

`registration.kind` is `"frozen-rig/1"`. The registration validator is shared
with `interview --check` and opts in only versions carrying `registration`.
Existing versions keep their contract, so this additive writer adds no SINCE
constant. When `n > maxRegistered + 1`, every skipped number `K` between the
previous highest registered version and `n` must already have at least one
unregistered destination directory (`outputs/v<K>`,
`evidence/v<K>/registration` or `derived/review/v<K>`) present on disk at
registration (re-verified before rename); the writer records the admission
receipt `registration.skipped` as `[{n:K,destinations}]`, and `interview --check`
validates that receipt (`prevMax + 1 .. n - 1`, unregistered numbers and
nonempty canonical destination paths) without re-statting historical directories
after archival or in retained closures. Unexplained empty gaps, occupied
destinations on `n` itself, registered numbers in `skipped` and non-directory or
symlinked destination paths at registration refuse. Versions that advance by one
(`n === maxRegistered + 1`) omit `registration.skipped`. The writer validates
its registration and normal
package identity,
checks that project bytes are unchanged during copying, then atomically records
the new version. A refused write preserves project bytes and removes its newly
created outputs, retained inputs and review package. Retry uses the same next
number after a refusal. A successful version remains frozen.

Registration leaves stage, signoffs and verdicts intact. The human review uses
the emitted review package, existing review/signoff writers record the result,
and `advance` performs the authorized forward move. The synthetic public-render
fixture and its producer commands are documented in
[tests/fixtures/rig-registration](https://github.com/rig-c/create/blob/main/tests/fixtures/rig-registration/README.md).

### Migrating work done before the interview

Keep `kind: "rig"` or `"post"` and add `pre_interview: true`. The flag records
when the work was made while preserving which review judges it and which rig
post work rests on. These versions need no `provenance`. Create-built versions
continue to cite their interview and retain the user's words in verdicts.

A pre-interview verdict has create's `by`, valid `at`, `review`, `verdict`,
`source` and `on_items[]`. When the words survive, keep them in `verbatim`.
When only someone's record of the user survives, set `verbatim: null`, state
that it is a record in `note`, put the record there and name its `source`.
The check requires the note and source. A summary never becomes an interview
quotation. Historical `not-asked` items remain in the verdict without invented
`additions[]` in today's guide. Current answers and sign-offs are still checked.

Keep the complete original verdict array unchanged in `original_verdicts` on
the version. Its entries occupy the same indices in `verdicts[]`, each copied
unchanged into `as_recorded` beside the converted fields. The check compares
all fields and the array order, including repeated verdicts. Further reviews
may be appended without `as_recorded`. The original `verdict` string maps by
this exact table, also exported as `PRE_INTERVIEW_VERDICTS`.

| Original `verdict` | Create `verdict` |
| --- | --- |
| `accepted`, `Accepted` | `accepted` |
| `accepted (sent to owner)`, `Accepted (sent to owner)` | `accepted` |
| `bounced`, `Bounced` | `bounced` |
| `provisional`, `Provisional` | `provisional` |
| `accepted (HQ-provisional, sent to owner)` | `provisional` — the reviewer marked “HQ-provisional”, org HQ ruling 2026-11-06 |
| `accepted-provisional` | `provisional` — the reviewer marked “provisional”, org HQ ruling 2026-11-06 |
| `ok for now, polish wanted` | `accepted`, polish in `on_items[]` — owner ruling 2026-11-03; org ruling 2026-11-06 |
| `close, polish wanted` | `provisional`, polish as its open item — owner ruling 2026-11-03; org ruling 2026-11-06 |

An unlisted string is refused as `PRE_INTERVIEW_VERDICT_UNKNOWN`. Preserve it
and obtain an explicit mapping before extending the table. A converted value
that disagrees with the table is `PRE_INTERVIEW_VERDICT_MISMATCH`.

Every historical version lists its frozen `outputs[]` with project-relative
`path`, `sha256` and `bytes`. The check reads every file and compares its hash
and size. An existing `outputs_lost: { note, source, recorded }` declaration
retains the missing `{ path, sha256 }` bindings in `recorded`, the surviving
bindings in `outputs` (`outputs: []` when none survived), and the explanation
and its source. Both `note` and `source` must be nonempty strings. Earlier
`{ note, source }` declarations beside `outputs: []` remain valid. A loss
declaration without `recorded` beside nonempty `outputs`, a `recorded` entry
overlapping `outputs` or readable on disk, or `outputs_lost` on a create-built
version is refused (`PRE_INTERVIEW_OUTPUTS_LOST_MALFORMED`).
Handoff refuses a selected rig with `outputs_lost`
as `PRE_INTERVIEW_OUTPUTS_LOST`, and post records cannot use it as their rig
basis (`POST_ON_UNACCEPTED_RIG`). All
pre-interview versions precede the first create-built version, with positive,
strictly increasing `n` across the combined history.

For a lost build config, first recover the producer version from that version's
own source record and put it in `built_with["@rig-c/parts"]`. A version's
producer is recorded from its own source record, never inferred from neighbours.
A producer older than 2.4.0 receives `CG_GATES_PREDATE` on a CG rig.
An existing `config_lost: { note, source }` declaration remains valid on a
`pre_interview: true` version with absent or null `provenance.config`. Both
strings must be nonempty and explain the loss and name its source. A CG rig
receives `CG_GATES_CONFIG_LOST` instead of `CG_GATES_UNREAD`, preserving the check exit
when the rest of the record passes. A known old producer and a declared config
loss receive both warnings. The declaration is also available when the source
names no producer version. Handoff refuses a selected rig with this declaration
as `PRE_INTERVIEW_CONFIG_LOST`; post records cannot use it as their rig basis.
Build and accept a new rig with its retained config before post work.

An accepted pre-interview rig with surviving outputs and no config loss still
authorizes post work. Its human
`rig-review` verdict, valid acceptance time and
`rig-review` sign-off remain required. `handoff` reports `pre_interview` in
JSON and prints that status and the verdict's source in text. It also lists
the note and source of historical output losses, and refuses a selected rig
whose outputs were lost. A later rig
requires its own acceptance and supersedes the older rig in the usual way.
Other checks, including the CG gates where applicable, continue to run.

For an in-flight consumer project keeping history under `x-pre_create.versions`,
perform the following migration on its own decision record.

1. Preserve the original array and frozen outputs before editing. For each
   version, recover its complete original verdict array from the existing
   `as_recorded` entries or the source record. Keep that array in
   `original_verdicts` and retain each full entry as `as_recorded` at the same
   index. Do not replace a missing original with a reconstructed quote.
2. Move the historical entries into `versions[]`, keeping `kind` and adding
   `pre_interview: true`. Put them before the create-built entries, preserve
   a copy of the source id in `original_n` (number, string or `null`). Assign
   positive, strictly increasing `n` in record order. Non-null `original_n`
   values must be unique; multiple nulls are allowed. Rewrite `answers_feedback`
   version references and post `rig_version` references to the new `n`.
   Create-built versions carry no `original_n`.
   Every migrated rig version must retain a readable `at` from its build record;
   if no date can be recovered, stop the migration rather than inventing one
   (`RIG_VERSION_AT_INVALID`).
   Remove the moved `x-pre_create.versions` array. A nonempty array left there
   produces the `PRE_INTERVIEW_UNMIGRATED` warning while migration is pending.
   It preserves the existing check exit code. Migrated records are checked
   with the refusals described above.
3. Fill create-shaped verdict fields from known records, using the mapping
   table, stating their source and recording summaries as `verbatim: null`
   with `note`. Preserve carried `on_items[]` and map them to the interview's
   item ids. Recover dates from dated evidence without inventing them.
4. First record any producer version named by each version's own source in
   `built_with`; never infer it from neighbouring versions. Preserve valid
   `config_lost` and `outputs_lost` declarations already on the version,
   including the earlier `{ note, source }` output-loss shape beside `outputs: []`.
   Restore the build config and its provenance binding if it survived. If the
   source documents a lost config, retain `config_lost: { note, source }` as
   part of that imported history. A version with that declaration cannot
   authorize post work.
   Restore each frozen output and record its actual `path`, `sha256` and
   `bytes`. For documented output loss in the imported history, `outputs_lost`
   retains the known loss in `note` and its record in `source`. Keep any readable
   outputs in `outputs` (`outputs: []` when none survived). The `recorded` form
   retains the missing `{ path, sha256 }` bindings. Check that all
   `answers_feedback` and `rig_version` references use the new `n`, including
   references from create-built entries. Retain acceptance stills and genuine
   stage sign-offs. The flag
   supplies no missing review evidence or sign-off.
5. On the first create-built version, `answers_feedback` lists the earlier
   feedback it answers, including carried items where relevant. Keep that
   version's provenance and interview words.
6. Run `rig-create interview --check <project dir> --json`, resolve the named
   refusals and inspect `rig-create handoff <project dir> --json` before post
   work. The synthetic [migration fixture](https://github.com/rig-c/create/blob/main/tests/data/pre-interview.json)
   contains one bounced rig and one accepted rig carrying a timing item.

## Owner language

Ask the owner for their language and declare it with
`rig-create init <dir> --owner-language <tag>` or
`rig-create owner-language set <tag> [<dir>]` on an existing project. For a
collection member, pass the flag to `init --member` or set it in the member.
Create stores the canonical tag, for example `ko` or `en-US`, in
`project.json.owner.language`. A restart carries it forward.

Drafting can proceed while the language is undeclared. A new live publication
requires a valid declaration. `interview --check` reports a missing or invalid
declaration as a warning, including on old records. Already queued
publications can reconcile under their existing record bindings.

Use the declaration for authored prose on Review pages. Keep proper names,
measurements, machine identifiers and owner quotations intact. A character
test would reject names such as `Spine` and readings such as `0/16` in Korean
copy, so Create checks the declaration and leaves wording to the author.
Review's interface language is selected separately.

## The record, field by field

Top-level fields of `project.json`:

| Field | Holds |
| --- | --- |
| `schema` | `rig-create/project@0` |
| `name` | the folder name; a short identifier |
| `title` | the human title of the painting or rig |
| `owner.language` | explicit owner language tag for authored Review text |
| `stage`, `stage_values` | the current stage and the list it comes from |
| `signoffs[]` | every human signature: `stage`, `checkpoint` (step id or `null`), `by`, `at`, `verbatim`; plan signatures add `steps[]` naming covered steps and `step_hashes` binding their approval fields. `by` names whose decision is recorded, including their delegated instruction written by an agent, and `by: "agent"` remains refused (`SIGNOFF_NOT_HUMAN`). |
| `interview` | `question_set` (the prompt set and package version the waypoints were read from), `held`, `date`, `interviewer`, `respondent`, `framing[]` (`id`, `text`, `source`, `required_for`, `answer`, `history[]`), `waypoints[]` (`id`, `config[]`, `prompts[]` of `id`/`text`/`source`/`required_for`, `guide`, `history[]`), `post` (`held`, `date`, `items[]` shaped like waypoints with `guide`) — answer shapes in [INTERVIEW.md](INTERVIEW.md) |
| `plan` | `drafted_by`, `drafted_at`, current unique `steps[]`, optional append-only `replaced[]` — above |
| `plan.replaced[]` | full previous `step`, `sha256` from `stepHash(step)`, `action` (`revised` or `removed`), ISO `at`, drafter `by`, identified by `step.id` plus `at`, in nondecreasing date and write order |
| `split` | the `assemble` checkpoint's data: `label_values`, `proposal_image`, `proposed_by`, `proposed_at`, `parts[]` (`name`, `label`, `note`) |
| `inputs[]` | `path`, `sha256`, `bytes`, `origin` (where the file came from, in words), `at` (writer timestamp) |
| `derived[]` | `path`, `what`, `command`, `inputs[]` (`path`, `sha256`), `bytes` |
| `current` | One producer-backed or adopted result per kind, with file and dependency hashes. |
| `comments[]` | Comments and the content hashes of the files they saw. |
| `versions[]` | Historical numbered results, when present. |
| `archive` | `null`, or `{ "where", "at", "by" }` if the finals were moved out of the project |
| `collection_binding` | optional on collection members: `{ "path", "sha256", "spec": "rig-create/collection-binding@1", "collection_sha256" }` binding a project-relative snapshot of `../../collection.json` so retained checks and model-free record publication run without reading outside the member root |
| `notes[]` | free text that is not a decision; anything that is one goes in the field it belongs to |

## How an agent resumes a project

1. Read `project.json`, then run `rig-create next` from the project. For a
   collection member, also read its [collection record](COLLECTIONS.md).
2. Read the current plans, any open chat choices and comments. Compare the
   files named in each comment with the current output hashes before acting.
3. Check registered input and derived-file bindings. If an earlier artifact
   changed, rerun the affected producers and use the corresponding `record`
   writers to rebuild upstream first. Keep the project at its current stage
   while correcting its data.
4. Take the next stage move only after reading the remaining moves in that
   stage. Use `interview --check` at the completed boundary.

### Registering immutable inputs

```sh
rig-create input add inputs/source.png [<project dir>] --origin "synthetic source exported by the painting tool" [--painting [--projects-root <dir>] [--same-artwork-reason <file>]] [--json]
```

Run from the project, or pass its directory after the source path. The writer
appends `{path, sha256, bytes, origin, at}` using the file's raw bytes and the
current UTC timestamp. `--json` prints that record. It refuses an escaping or
missing source, an already registered path, and changed bytes under a
registered name. Add `--painting` to declare this registered input's path as
`project.painting`. Each project has one declaration. A second declaration
refuses with `INPUT_PAINTING_EXISTS`, preserving the original painting and reason.
Only `init --painting` and `input add --painting` compare the declared file
against sibling inputs. They refuse with `INIT_ARTWORK_EXISTS` when a
`project.json` directly under `--projects-root` (default the project's parent
folder) has an input with the same sha256, unless `--same-artwork-reason <file>`
is given. This records `same_artwork: { reason, at, projects }`, preserving any
previously recorded reason. Both artwork options require `--painting`.
Plain `input add` accepts identical inputs across sibling projects. Older
records may omit `painting`. Position, name and file type never declare it.
The shared checker refuses `INPUT_PAINTING_INVALID` when a declaration is not
the path of a registered input. Restart validates and preserves the declaration.
A changed source needs a new file with a new name. A refused write leaves
`project.json` byte-identical. The shared checker checks complete records against their retained files. Incomplete
writer metadata is `INPUT_WRITER_MISSING`, dated by `inputs[].at` from
`INPUT_WRITER_SINCE`. Earlier or unreadably dated entries WARN and retain their
original history.

`input add` accepts regular files. Passing a folder returns
`INPUT_FILE_UNREADABLE`. For full layers that are already prepared and cannot
be regenerated, keep the entire folder, including `layers.json`, at
`inputs/layers/` so a fresh clone carries it. Record the folder with the source
painting that produced it.

```sh
rig-create derived add [<project dir>] --source inputs/source.png --file inputs/layers [--operation <words>]
```

The writer records a `derived[]` entry of `kind: "run"` with the source hash,
each member's path and hash, and the folder digest. `interview --check` reports
changed bound bytes as `DERIVED_FILE_CHANGED`. A missing run folder produces the
`DERIVED_RESULT_MISSING` warning. Regenerable runs can stay under `derived/`,
which a fresh clone omits. Before assembly, `next` looks for `layers.json` in
`inputs/layers/` first, then in `derived/layers/`.

## Prepared inputs and agent-found bounces

`rig-create derived add [<project dir>] --source inputs/source.svg --file derived/prepared.svg --operation "external scale and white composite"`
records work already performed by another tool. It appends one `derived[]`
entry; it transforms no pixels and changes no sign-off or stage. `derived add`
is used instead of `prepare` because the operation has already run elsewhere.
Both files must exist, have distinct project-relative paths, and be readable.
Neither may be `project.json`: appending the record would change its own hash.
The command measures both sha256s before writing anything:

```json
{
  "kind": "prepared-input",
  "source": { "path": "inputs/source.svg", "sha256": "<64 hex digits>" },
  "path": "derived/prepared.svg",
  "sha256": "<64 hex digits>",
  "operation": "external scale and white composite",
  "at": "2026-11-23T00:00:00.000Z"
}
```

`interview --check` requires the source and verifies its hash. A missing source
or changed bytes in either present file are refused by name. A missing result
warns with its file name and recorded operation, so a fresh clone passes while
regenerable intermediates are absent. Only entries tagged `kind: "prepared-input"` use this contract; older
untagged intermediates and projects with no `derived[]` entries keep passing.
Restore derived files with the recorded operation when needed. The recorded
hashes describe the bytes that must return.

`derived add` stamps each file or run entry with the same writer clock used
by sign-offs. Historical entries without `at` stay unclassified for edit
coverage and retain their original fields when new entries are appended.
When a dated result matches a named part image's path and sha256 and follows
an execution checkpoint sign-off, `check` expects a finalized parts-review
verdict dated strictly after the entry. It compares the part name and sha256
in the retained Review response. `check` identifies part images from the
draft's bound parts manifest and inventory or from a recorded part-image
correction's `after` binding, which works before a replacement draft is
registered or published. An `assemble.edited_parts` input also identifies a
part when the bound manifest's producer receipt names the part and resolves
to exactly one matching file and sha256 in the draft's `config_inputs`.
Copies at other paths and relocated references without this exact binding
leave that input unclassified. `PART_EDIT_UNCOVERED` names the missing verdict on historical numbered records;
on the current path, assemble and record `current.parts` and relay any owner
chat sign-off.

For a producer plate, supply `--source` for both its painting and uploaded mask,
`--file` for its output, and `--receipt` for its `rig-parts-plate-receipt/1` JSON.
The optional `receipt` records `{ path, sha256, spec }` from raw bytes. Its file
must stay inside the project with no symlink components. Receipt paths resolve
relative to the receipt directory. The checker compares declared paths and hashes
to the derived sources and output, without repeating producer measurements.
A retained scene registration identifies a derived plate. Its earliest scene
`at` dates missing-receipt warnings or refusals under `PLATE_RECEIPT_SINCE`.

The filled example ships synthetic SVG bytes under
[example-prepared](../templates/example-prepared/); copy `source.svg` to
`inputs/preparation-source.svg` and `prepared.svg` to `derived/prepared.svg`
when materializing its prepared-input record. These fixtures demonstrate
recording, not a claim that the tool performed or verified pixel processing.

Busy-ground figure masks have a coverage gap: foreground subtraction excludes
character pixels under that plane, so `SETUP_MATCHES_PAINTING` can pass with
parts missing there. Keep the [default recipe](CHECKS.md#busy-ground-figure-masks).
A character-plate matte can include inpaint fill as figure;
[#113](https://github.com/rig-c/create/issues/113) tracks that upstream plate-making
problem.

An agent rejecting its own route mid-step records it in that guide's
`history[]`, separately from human `versions[].verdicts[]`:

```json
{
  "at": "2026-11-11T08:00:00Z",
  "bounce": {
    "cause": "agent",
    "failed": "The first split merged the eyelids into the face",
    "bar": "Blink needs the eyelids as their own layers",
    "replacement": "Run a head pass as well as the full pass"
  }
}
```

`failed`, `bar`, and `replacement` are non-empty text: what failed, against
which bar, and what replaced it. This record does not grant a new user choice
or sign-off and does not create a human review verdict. The check reads local
histories and the collection histories an inherited answer cites. Compatibility
is per history entry's own `at`, not the project's age: malformed bounces before
`AGENT_BOUNCE_SINCE` (`2026-11-05T00:00:00Z`), or with no readable date, warn
with the new shape. Malformed bounces on or after it are refused.

### The package handed to rig review

Historical retained review packages. For current work use the live current selector described in LIVE-REVIEW.md.

`rig-create review-package` is retired (`NUMBERED_WRITER_REMOVED`, exit 2);
record new rig builds with `rig-create record rig --from <dir> --config <file>`
and open them in Review with `rig-create job open --current rig`. Existing
numbered rig versions retain their read-only `review_package` records and
`derived/review/v<N>/` copies, where the config sits at `config.json` and
the build files under `out/`. Every config-relative file named by the installed loader was copied at its relative path and included in the frozen inventory, including nested requirements, animations and a file-based control skeleton. The packaged build includes `rig/rig.json`,
`rig/motion.json`, `rig/mesh_report.json` and
`check/build/skeleton.model.json`. Copies preserve the package when the build
directory is cleaned. The package also retains `setup_painting.figure_mask.path` from the frozen requirements at its requirements-relative path with its declared SHA-256 and package binding.

A config's named files are bound build inputs in versions and drafts, with draft inputs recorded separately as optional `config_inputs` path/raw-sha256 bindings while `files` remains outputs. A draft's named input binds at its project path wherever it sits inside the project, and is not copied into `derived/drafts/<id>`; only the draft's config, parts and outputs live under that root. A named input outside the root is a project input, not a regenerable draft artifact, so its absence refuses rather than warning `DRAFT_RIG_UNAVAILABLE`. A named input that is a directory, such as a See-through occluder plate named by `assemble.occluders[i].plate`, binds its producer's `receipt.json` — as `{path: <dir>/receipt.json, sha256, directory: <dir>, spec}` in a draft's `config_inputs`, and as a copied and hashed `<dir>/receipt.json` entry in `review_package.files` — where `spec` is the installed parts' `PLATE_RECEIPT_SPEC` and the receipt must declare it; the receipt binds the plate's unreferenced sibling images, which create does not copy, hash or re-verify (any sibling explicitly declared as its own config input, such as `assemble.occluders[i].image`, is copied and hashed as that independent input).

The version's `review_package` field records `config` (`path`, `sha256`),
`from` (the declared build directory), `files` (sorted package-relative
`{path, sha256}` entries, including the copied config), and `open`:

```json
{"open":"rig-review open 'derived/review/v1/out'"}
```

Run that open command from the project directory. Review recognizes `out/`
as a build root, opens its `check/` package and discovers the config beside
the build root. The installed review package documents this discovery under
*Producer handoff* in `docs/REVIEW_PACKAGE.md`. Its handoff hash identifies
the exact copied config. The hash check binds the copies to this version's
recorded input snapshot. The producer baseline in review determines whether
those inputs reproduce the inspected rig.

`interview --check` warns `REVIEW_PACKAGE_MISSING` when a create-built numbered
rig version has no recorded package or when its `derived/review/v<N>/` tree is
absent after a fresh clone. A present package must match the complete recorded
file list and hashes; restore missing or altered frozen bytes from git history
rather than rewriting the numbered version. Post versions go to direction
review, outside this package contract. Pre-interview versions retain their
existing history and output checks and are exempt from `REVIEW_PACKAGE_MISSING`
warnings.

The frozen numbered example retains both `review_package` records from the
public writer and their package bytes. Verify the frozen files and reader
results with `bun scripts/check-example-numbered.ts <fresh directory> --check`.
The older synthetic producer inputs under `templates/example-review/` still
support the legacy reader and writer fixtures.

Apply results return in review feedback as `feedback[].context.applied`.
Keep the JSON written by `rig-review feedback` in the project and record one
applied round on the next version as `review_origin`:

```json
{
  "feedback": { "path": "evidence/review-feedback.json", "sha256": "<file SHA-256>" },
  "source_version": 1,
  "feedback_id": "<feedback item id>",
  "applied": { "schema": "rig-review-applied/1", "...": "complete context.applied object" }
}
```

The containing version is the next-version link. `source_version` names the
immediately preceding version of the same kind. Copy the selected item's
complete non-null `context.applied` into `applied`, preserving every field.
A build made without feedback records `review_origin: null`, including the
filled example. This declaration is independent of human `answers_feedback`.

The check binds the feedback's bytes, selected item and applied result to the
source package's config, handoff files and inspected compiled model. In the
released folder adapter, `reviewedSource.rig` identifies that compiled model
and `motion` is null; producer rig and motion hashes live in `handoff.files`.
The retained feedback is a single-build `rig-review-session/1` export.
Record the resulting version's outputs, hashes and provenance and write its
review package as usual. This chain records the applied result and the next
build's declared origin. Create does not execute the Apply or build.

A missing declaration on a version dated before
`APPLIED_REVIEW_SINCE = 2026-11-06T00:00:00Z`, or without a readable date,
warns to preserve in-flight history. From that boundary it is refused.
Pre-interview versions retain their historical contract.

## Per-ask guide coverage

Rig waypoint guides carry `asks: [{ "id": "tracks", "state": "user" },
{ "id": "extent", "state": "delegated" }, …]`, naming each applicable ask
in `src/waypoints.ts`. A user entry points to the guide's existing `verbatim`
and `value`; it is a recorded interpretation, not automatic proof that prose
answers a question. A delegated entry records an explicit hand-off in those
words and uses the guide's `agent_decision`. Its free-text `covers` still names
the delegated remainder; its `value` and `reasoning` are written before approval.
Whole-guide delegations list every ask as delegated. Not-applicable waypoints
need no coverage. `states` and `transitions` apply only to `fullscreen.game_logic`; `tracks`
and `blink` apply to other rig types. Post items are outside this contract.

The independent `ASK_COVERAGE_SINCE = 2026-11-05T00:00:00Z` boundary reads the
resolved guide's own `at`, including inherited guides. An older or undated guide
with no `asks` is warned about, preserving its exit code. An explicitly recorded
list is checked regardless of age. Missing, unknown, duplicate or invalid entries
must be fixed; free-text `agent_decision.covers` alone is not per-ask coverage.


## Explicit adoption of the split interview

New projects use `rig-create/stage-order@2` for their interview order. The
historical split used
`interview.order: { "spec": "rig-create/stage-order@1", "adopted_at": "<clock ISO date>" }`.
A date does not establish which contract was used. An unsplit record keeps
its old checks and gets one
`STAGE_ORDER_LEGACY` warning: its old rig guides are historical answers, never
certification that they were asked after parts. No signature, checkpoint hash
or old version is rewritten. Under the historical split adoption procedure,
the operator preserved the old rig guides whole in
that question's `history[]`, asked fresh answers against accepted parts,
re-signed `interview` for the changed answers, and recorded the first human
`signoff rigging-interview`. The receipt carries adoption and the live
parts/structure context. The filled legacy example is frozen in
`templates/legacy-example-project.json`. Checked with Parts 2.16.0, it warns with that order warning plus
`QUESTION_SET_STALE`, because its frozen question set remains at 2.14.1, and it is refused by the build-identity gate
(`REVIEW_PACKAGE_CONFIG_MISMATCH` on v1 and v2), because its versions, dated after
`BUILD_IDENTITY_SINCE`, claim configs their review packages do not carry. Its rig-review and direction-review signatures also postdate `SIGNOFF_TARGET_SINCE` and lack targets, so each refuses `SIGNOFF_TARGET_MISSING`. Its interview, two plan-approved and post-interview signatures also lack answer bindings and each refuses `SIGNOFF_ANSWERS_MISSING`. Its bytes stay frozen.
The frozen numbered example is a synthetic new-order narrative with zero refusals and warnings.

Framing and source (`seethrough`, `assemble`) are the first interview. A
`plan-approved` signature covers only those parts steps in new-order records.
The later `rigging-interview` covers `bones`, `meshes`, `constraints`, `motion`.
Keep `phase: "rig"`; approval is resolved by step, not phase alone. Legacy
`plan-approved` retains its old all-rig-step coverage. Post approval is unchanged.
`plan.drafted_at` dates the parts plan; `plan.rigging_drafted_at` dates the later
rigging plan, so drafting it does not invalidate the earlier parts signature.
Each plan signature hashes only its covered steps. `--steps` cannot cross
approval ownership. Pending later steps and answers may remain unfilled before
their interview. Current execution follows `next` without waiting for approval.

The hand pass is the correction loop of `rig-review`, including rig and
animation inspection, described corrections and direct edits. It adds no stage
or acceptance authority. Existing `review_origin`/applied-review chains retain
producer feedback; `review_origin: null` remains legal for a first rig. A
separate choice-answer schema and correction-path union are subsequent cards.

## Labelled draft rigs and structure decisions

Historical numbered drafts are retained for reading. The current structure snapshot is taken from recorded parts.

After assemble, `parts`/`parts-review` may use a proposed draft to inspect meshes
and refine chest structure before asking the production rigging plan. The
draft's proposed bones and weights are not the person's rigging answers.

```sh
rig-create job open [<dir>] --draft <id> --reviewer <reviewer> --role owner
```

`draft-rig` and `parts-review` are retired (`NUMBERED_WRITER_REMOVED`, exit 2);
new work records `current.parts` with `record parts --from <dir> --config <file>`
and opens it with `job open --current parts`, while `job open --draft <id>` opens
an existing recorded draft view-only (`subjects: []`). See
[the parts-review cycle](#the-parts-are-reviewed-before-rigging).

Stored `drafts[]` entries hold `{ id, kind: "draft-rig", at, producer: {name,version},
config: {path,sha256}, parts: {path,files:[{path,sha256}]}, files:[{path,sha256}] }`.
`parts.files` binds `parts.json`, `parts/*` and the raster `parts.json` itself
declares under `painting_in_rig`; an undeclared file is not bound, and a draft
recorded before the declared raster was bound warns `DRAFT_DECLARED_FILE_UNBOUND`.
`producer` is the `package` of the `rig-run/1` `run.json` parts writes beside
`rig.json` (`<out>/run.json`, or `<root>/rig/run.json` in a build root), which
`files` already binds; a malformed or other-spec stamp refuses under its
`RUN_RECORD_*` code. Without one, `producer` is the installed `@rig-c/parts` and
the check warns `DRAFT_PRODUCER_ASSUMED`; a recorded producer that disagrees with
its bound stamp warns `DRAFT_PRODUCER_MISMATCH`.
All files must resolve under `derived/drafts/<id>/`. Standalone `rig --out`
requires explicit `--parts`; only an unambiguous build root containing
`parts.json`, `parts/` and `rig/` supplies those inputs implicitly. Ambiguous
layouts refuse, and new registrations require exactly one stack candidate at
`D/recomposite_rig.png` or, when the recorded parts directory D is named `rig`,
`D/../render/recomposite_rig.png`; missing or ambiguous candidates refuse with
`DRAFT_RIG_STACK`, remedied by re-running `rig-parts build` into the draft output
or keeping assemble's `render/` beside `rig/`. Symlinks out of the root and changes to present recorded input bytes refuse.
Absent ignored draft files warn as `DRAFT_RIG_UNAVAILABLE`, including after a
clone; they do not invalidate an accepted record. Present files still verify
even when another file is absent.
These are **create-owned artifact identities**. The config/output association
is a declaration, not measured reproducibility or producer provenance. There
is no retained producer handoff file here: review constructs its own live
handoff when it opens the draft.

Drafts allocate no production version number. A declared draft, reserved draft
path or registered draft artifact cannot be reviewed, packaged or handed off
as a `versions[]` rig. A separately authorised production build gets its own
output root and numbered version. This checks declared artifact identity;
it does not claim to recognise untracked byte copies after their identity is
stripped. Identical model hashes alone are not blacklisted.

`structure-snapshot` retains a declaration snapshot from the draft before the
human review. Approved UI verdict ingestion binds it as the parts-review
signature's `structure`; the midflight separate signoff uses `--structure-file`.
It is not a fabricated review export. The snapshot has this shape:

```json
{
  "schema": "rig-create/structure-decisions@0",
  "draft_id": "sample",
  "config": { "path": "derived/drafts/sample/config.json", "sha256": "<config hash>" },
  "entries": [ { "path": "/meshes/torso", "value": { "contour": { "regions": [] } } } ]
}
```

Each entry is the complete exact `meshes.<part>` declaration, including
`contour.bust` or `contour.regions` where present. Paths use JSON Pointer
escaping. Explicit `entries: []` is legal when no declarations are carried.

A production config may differ from this snapshot only when a live (not
lapsed) `rigging-interview` sign-off with `checkpoint: null` follows that
parts-review sign-off, and `interview.waypoints[meshes].guide.at` is strictly
after parts-review and no later than the rigging-interview sign-off. The
interview approval must already exist at the version's build time. Otherwise,
answer the rigging meshes guide, or renew parts-review.

On numbered versions, `versions[n].provenance.structure_delta` records the delta
between the retained snapshot and config: an ordered list of `{entry, snapshot, version}`,
where `entry` is the snapshot JSON Pointer and the other fields are complete
declarations (`version: null` means absent). It omits the field when unchanged.
The check recomputes it and refuses `STRUCTURE_DELTA_MISMATCH` on disagreement.
A recorded delta accepted by that `rigging-interview` sign-off raises no
warning, and no producer measurement is introduced.


The parts verdict names no per-declaration approval: an approved verdict
approves the reviewed draft. So `structure-snapshot` copies `draft_id` and the
draft's own `config: {path, sha256}` binding, and writes one entry per key of
that config's `meshes`, in the config's key order, each value copied exactly.
A config without `meshes` gives `entries: []`. It computes no mesh and requires
no verdict: an absent, pending or changes-requested verdict does not prevent
snapshot preparation. Approval and parts/output membership remain signature
and verdict-ingestion gates; a snapshot alone authorizes neither signoff nor
stage progression. It refuses an unknown draft
(`STRUCTURE_SNAPSHOT_DRAFT_UNKNOWN`), a draft config whose bytes changed since
the draft was recorded (`STRUCTURE_SNAPSHOT_CONFIG_CHANGED`), and an `--out`
that is not a literal project path (`STRUCTURE_SNAPSHOT_OUT_INVALID`), is under
an ignored root (`STRUCTURE_SNAPSHOT_OUT_IGNORED`) or already holds different
bytes (`STRUCTURE_SNAPSHOT_OUT_EXISTS`). The candidate is validated with the
rules the check applies to a signed snapshot before any byte is written, and a
refusal leaves no new or changed file. An `--out` that already holds the same
bytes is left as it is and the command succeeds. It writes only `--out`, never
`project.json`. Fresh approved UI ingestion binds the retained snapshot for
that draft without an extra argument. Prepare a fresh snapshot for each new
draft before publishing and asking for its verdict. Only the midflight separate signoff uses `--structure-file <path>` to
bind the file.
The snapshot must live outside ignored roots, such as `evidence/`; the writer
refuses paths or aliases into ignored storage. The writer hashes the retained
file and checks its config/declaration identity when the draft config is
available. A clone still checks the snapshot hash/schema and its recorded
config identity, without requiring absent regenerable draft artifacts. It
stores `draft_id` and `structure:{path,sha256}` on the parts-review sign-off.
It does not apply patches or measure geometry. The later interview reads this
human-approved snapshot instead of re-asking its structure as a guess.
`signoff rigging-interview` resolves its `accepted_parts:{signoff_at,evidence}`
and `structure` from the live human parts review and stores a shared
`interview.rigging_context`, outside the answer union. Fresh rig guides must
follow that approval and precede their rigging signature. Contradictory retained
production config declarations require renewed approval rather than a silent
override. Each production version uses the latest structure approval live at
its build date, with supersession by amendments or historical reopens evaluated at that date; a later
approval does not impose its declarations on old versions. Both new-order writers validate the full candidate before writing.

Mesh sign-off UI evidence from review#365 is optional in this contract, not a
shipped-capability claim or mandatory gate. Review/producer owners validate the
actual editors and mesh rendering. Create's synthetic tests prove record
binding and refusals, not the physical correctness of a chest rebuild.

Verify the synthetic numbered record and its retained draft files with
`bun scripts/check-example-numbered.ts <fresh scratch dir> --check`.

The [synthetic bound chain](../templates/example-chain/README.md) carries one
project from its labelled draft and approved parts through a packaged rig,
rig-review, signed post interview, authored direction and direction-review.
`bun scripts/generate-example-chain.ts <fresh scratch dir> --check` reproduces
it. The public writers record signoffs, rig/post review verdicts, the review
package, immutable input inventory and authored direction. The parts verdict
is a synthetic review-tool export from `tests/parts-package.ts`, recorded as a producer step.
`chain.json` names seed declarations covering forward stage movement,
`plan.steps (setup and status progress)` with `split.parts`, and the frozen rig
registration declaration. Its source inventory is written by `input add`. Each seed
declares its consuming command and records that command's step index. Status progress is forward-only,
and signed plan fields stay bound. Post steps are added after rig-review,
before the post-interview options.
The direction binds that package's compiled model, built from the approved
parts. Its comparison report records the identical painting and assembly.
The retained setup still is the assembly recomposite. Rendered motion and
camera behaviour require separate producer validation.

## Correction paths: described and made

A correction lives in project-level `corrections[]`. A Parts correction can
precede the first production version. Adopt with `correction --adopt`;
this writes `corrections_contract: {schema: "rig-create/corrections@1", adopted_at}`.
No stage or interview-order schema changes. New projects and the filled example
adopt it with an empty list. Older records get `CORRECTION_PATH_LEGACY` without
inventing corrections, rewriting dates, or changing their existing origins.

Every record has `schema: "rig-create/correction@1"` (or `@2` for authored
direction descriptions), `id`, `path`, `by`, `at`,
`verbatim`, optional text `source`, `stage`, `on`, `artifact`, `outcome` and
`resolves`. `path` is `described` or `made`. The correction's `stage` identity
is `parts-review`, `rig-review` or `direction-review`. `on` is the source
identity. `outcome:null`
means open. A closure sets outcome once and adds `closure:{by:"agent",at,reasoning}`
with create's clock. That note is an agent declaration, never a human quote or
acceptance. `resolves:null` or an earlier correction id records an append-only
replacement; the predecessor remains history and is discharged only by a
completed valid replacement.

- `described` uses `artifact:{kind:"description"}` and unchanged human words.
- A made preview uses `artifact:{kind:"config-patch",patch:{path,sha256},
  state:"preview/pending",feedback:null}`. Its raw file hash is its own identity;
  it makes no claim about review's `patchSha256`.
- A made session uses `artifact:{kind:"config-patch",state:"preview/pending",
  feedback:{file:{path,sha256},item_id}}`. The patch is the selected session
  item's `context.applied.patch`. With a bound result and passing producer
  summary, closure changes state to `applied-and-checked`. An optional retained
  preview `patch` must be parsed-deep-equal to the embedded patch. Create retains
  `applied.patchSha256` as review's claim and never recomputes it.
- Other made operations use `{kind:"unsupported",operation,reason,files,
  producer_schema}`. `operation` is `mesh-delta`, `retarget`, `keyed-animation`
  or `other`. For example, `rig-review-applied/3` is a mesh delta, not a config
  patch. Its opaque producer evidence is retained; completion stays pending.

The pinned patch is exactly `rig-review-config-patch/1` with the five keys
`schema`, `config_sha256`, `ops`, `producer:{name,version}`, `op:{cmd,args}`.
`ops` contains 1–256 add/replace `{op,path,value,name?}` or remove `{op,path,name?}`
operations, with nonempty RFC 6901 pointers and the published non-path flag
allowlist. The session is `rig-review-session/1`, the checked patch Apply is
`rig-review-applied/2` and its summary is `rig-review-check-summary/1`. Source
config, inspected model and handoff input hashes bind to the source. Summary
`pass:true`, `exitCode:0`, `gate:true`, a nonempty line and at least one `PASS`
bar are required. A named `FAIL` or a status outside parts 2.16.0's
`PASS | FAIL | SKIP | WARN | CLEAR | REPORTED | UNCLASSIFIED` set refuses.
A bar named skipped by the producer line cannot be `PASS` in the map.
Report-only SKIPs may be absent from that line. All accepted statuses remain
verbatim by name. Resolution reasoning and text output state the PASS count,
every non-PASS name/status and the retained producer line. The
outcome's retained compiled-model SHA must equal `applied.modelHash`. A built
preview or unknown/failed check cannot claim checked completion. Optional
published route/files/environment context is retained. Optional `stageInputHash`
must be a 64-lowercase-hex SHA-256, accepted as recorded; create cannot re-derive it from the package.
Summary `source` may be absent or `remesh`, `retune`, or `check`, under the same producer-summary gates. No patch application,
producer measurement, build or diff is recomputed by create.

@1 identities are `{kind:"rig"|"post",n,config:{path,sha256},model:{path,sha256}}`,
`{kind:"parts",manifest:{path,sha256},files:[{path,sha256}]}`, or
`{kind:"draft",id,config,parts,model}` (parts is `{manifest,files}`).
A rig binds to its version's provenance config and frozen review package model.
The checker reads a stored @1 post's config from `provenance.config` and its
model from the retained output selected by the historical `--model-file` flag.
This binding identifies output bytes only,
without a parts, rig or CG claim. `config-patch/1` is rig/draft-only: a direct
post edit is unsupported. A described post closure requires changed output bytes
under @1, or a different bound direction document hash under @2.
Parts identities retain a complete sorted parts.json + parts/ file inventory.
Draft identities match the labelled draft inventory, including a retained
compiled model when that reviewed identity is selected. Missing regenerable
files never count as correction completion: retain source and result bytes.
Paths must be literal project-relative regular files without symlink traversal;
patch/session evidence belongs in tracked evidence. Outputs and draft files
must survive handoff/clone when used to close a correction.

Stored corrections keep the version identities they originally inspected.
An explicit `resolves` replacement must name the latest source at its capture
time. A future source timestamp refuses.

A result must be distinct, later and changed. Version and draft times bind the
ordering; for raw parts, create's later closure records the declared response
and changed inventory without inventing a producer timestamp. A numbered rig
made result retains the existing matching `review_origin` chain, including its
immediate-predecessor constraint. A first rig may still have `review_origin:null`;
no fake preceding rig is made for stage-1 corrections. `on_items` still names
interview answers and `answers_feedback` still links verdicts; neither is an
operation inventory. A correction does not supply a missing guide citation.

```sh
rig-create correction --adopt <dir>
rig-create correction record <dir> --id refine --path described --stage direction-review \
  --by owner --verbatim-file words.txt
rig-create correction resolve refine <dir> --by agent --reasoning-file reasoning.txt
```

The described direction writer binds the recorded `current.direction` as its
source, then binds a changed current output when resolved. New parts corrections
can use `--parts-file <retained parts identity JSON>`. The former
`--version`, `--model-file` and `--draft` forms were retired in 3.0.0 and
refuse before writing. `check` still validates stored corrections. For
repaints, assemble with `edited_parts` and record current parts. An existing
`--resolves <id>` link names the earlier correction.
A Review session item supplies its exact summary as verbatim. For a description,
give the owner's exact words with `--verbatim-file`.

Record, resolve and check share validation; writes use a same-directory temporary
file and atomic rename. Refusals leave project.json byte-identical. Unrelated
pre-existing interview holes do not prevent capture, but a writer cannot add a
new refusal or bypass correction validation.

Stage-1 corrections use parts/drafts outside versions. On the current path,
rebuilt parts enter through `record parts --from <dir> --config <file>` with a
fresh `structure-snapshot` and any relayed owner `signoff parts-review` via
`--owner-chat`. In historical draft loops, an approved verdict recorded the
parts-review signature for that corrected draft and snapshot. Production versions
still compare mesh declarations to the accepted snapshot. To change approved
structure, amend at the owning stage and record a fresh snapshot.

An amendment or a historical reopen supersedes corrections at or before its
cutoff for the covered stages. Later cutoffs accumulate. Amend the owning
stage before recording corrections under a live scoped approval.

| State | check | approval / handoff | approval cutoff | provenance | structure | CG |
| --- | --- | --- | --- | --- | --- | --- |
| described-open | pending/WARN | pending; attempted approval refuses | pass history | pending response, no citation authority | pass existing checks | pass existing checks |
| described-linked | pass declared linkage | pass correction gate only | pass history | pass linkage, citations still required | pass if snapshot matches, else refuse | pass if ordinary gates pass, else refuse |
| made preview/pending | pending/WARN | pending; attempted approval refuses | pass history | pending | pass current snapshot only | pass current config only |
| made applied-and-checked | pass exact result binding | pass correction gate only | pass history | pass linkage, not a replacement citation | pass if snapshot matches | pass if ordinary gates pass |
| invalid checked claim | refuse | refuse | no authority | refuse claimed linkage | mismatch refuses | no fabricated gate pass |
| unsupported | pending/WARN | pending; attempted approval refuses | pass history | pending opaque evidence | pass existing checks | pass existing checks |
| stage-1 parts/draft overlay | pass retained identity; absent closure bytes refuse | pending until corrected draft/parts is approved | parts-review suffix | identity only | pass approved corrected snapshot | pass / not applicable to parts |
| numbered rig overlay | pass source/result hashes | pending until correction and normal review complete | rig-review suffix | existing citations required | existing snapshot comparison | normal gates required |
| direction-review post overlay | pass retained declared output | pending until changed output and normal review complete | direction-review suffix | post citations still required | no new rig claim | no new CG claim |
| validly superseded overlay | pass history validation | pass exclusion from current obligations | pass with a valid human amendment or historical reopen | historical only | historical context | existing historical gates remain |

The overlays combine with path state; refuse overrides pending, which overrides
pass. A pass never waives existing gates or manufactures acceptance.

The small consumer fixture is `tests/fixtures/correction-path/`, generated through
writers by `scripts/generate-correction-fixture.ts <fresh dir> [--check]` before
full-example integration. Its checked positive is explicitly **synthetic
shape-only**, not a measured producer-gate result; see its README. Every retained
file uses its real byte hash. The frozen legacy example's exact warning set is
`QUESTION_SET_STALE`, `STAGE_ORDER_LEGACY`, `CHOICE_ANSWERS_LEGACY`,
`CORRECTION_PATH_LEGACY`, and it is refused by the build-identity gate and by
`SIGNOFF_TARGET_MISSING` twice and `SIGNOFF_ANSWERS_MISSING` four times as described above; the current filled example stays at 0/0.

### Masked part-image repaints

On the current path, an owner-accepted retouch enters through `assemble.edited_parts`
and is recorded with `record parts --from <dir> --config <file>` (or `record rig`).
The draft repaint writer was retired in 3.0.0. `check` still validates stored
part-image corrections. A historical `correction record` invocation captured
a `made` correction at `parts-review` on the parent draft:

```sh
rig-create correction record <dir> --id repaint-topwear --path made --stage parts-review \
  --draft <parent-id> --part topwear --part-image-file evidence/topwear-after.png \
  --mask-file evidence/topwear-mask.png --tool "gemini-image-probe r5 + mask composite with tone match"
```

The record carries `by: "agent"`, `verbatim: null`, and
`artifact: { kind: "part-image", draft, part, before, after, mask, tool, added_alpha_texels }`, where
`before`, `after` and `mask` are `{ path, sha256 }` bindings and `tool` is free
text naming the lever used. Its `on` (and an explicit `outcome`) is the draft
identity `{ kind: "draft", id, config, parts, model: null }`: a part-image edit
changes one part file, so it binds the draft's parts manifest and parts files and
no compiled model, and the parent draft may be one recorded from a standalone
`parts rig` output with no `skeleton.model.json`. Whether a later draft changed
is read from its parts inventory. A part-image record that bound a model is
still read, and its model must match the draft. Other draft corrections (`described`, a config
patch Apply) still bind the draft's one retained compiled model. For stored
part-image corrections, `check` decodes the PNGs and
refuse when `before` is not the parent draft's bound `<parts.path>/parts/<part>.png`
or `after` makes no change (`CORRECTION_PART_IMAGE_BEFORE`), when `mask` or
`after` dimensions differ from `before` (`CORRECTION_PART_IMAGE_MASK_SIZE`), when
`after` differs from `before` outside `mask` (`CORRECTION_PART_IMAGE_OUTSIDE_MASK`),
or when `after` increases alpha outside the mask (`CORRECTION_PART_IMAGE_ADDED_ALPHA`,
including the outside texel count). Alpha increases inside the mask are allowed.
`added_alpha_texels` counts texels where `afterA > beforeA`, including restoration
from transparent to opaque. The historical writer reported the count.
A present count must match the retained PNGs (`CORRECTION_PART_IMAGE_ALPHA_COUNT`);
historical records without a count remain readable.
In stored `drafts[]`, a later draft whose bound `<parts.path>/parts/<part>.png`
matched `after.sha256` resolved the correction automatically (or explicitly via
`correction resolve --draft <new-id> --by agent --reasoning-file <file>`). A draft
whose bound `parts/<part>.png` matches a `part-image` correction's `after.sha256`
whose correction is withdrawn, superseded, dated after the draft, or on another
part/draft refuses as `DRAFT_PART_REPAINT_UNRECORDED`. Independently of whether
any correction exists, `check` reads only named colour parts from the draft's
hash-bound producer `parts.json`; auxiliary depth maps are not part images.
Only a part with producer-declared `parts[i].provenance.edited_part` is checked
for a missing correction against the immediately preceding draft's same part.
If its bound bytes changed without a live correction for that exact
parent/before/after pair, `check` WARNs `DRAFT_PART_REPAINT_UNRECORDED`.
Create never infers a hand edit from byte changes: a fresh split with no edit
declaration does not WARN. The warning itself remains the record of the
historical gap. A correction written after the draft cannot repair that gap,
because postdated correction records refuse; preserve the historical draft record
and record new edits on the current path through `assemble.edited_parts` and
`record parts`. This warning introduces no dated refusal or SINCE constant.

### Authored camera direction (create#92)

Create owns the authored camera and timing document, not depth or `config.turn`.
Review previews through the published `@rig-c/play` runtime (review README,
*delivery flow*); create renders nothing. A document is authored data, not proof
of a rendered take, seamless looping, source-animation extent, or a parts gate.

On the numbered flow for a project without `current`, adopt the direction
contract with `rig-create direction --adopt <dir>`. It writes
`direction_contract:{schema:"rig-create/direction-contract@1",adopted_at,
grandfathered_posts}`. The sorted, unique post numbers are existing posts at
adoption. They remain exempt from a missing direction document; explicit
bindings are always checked. There is no date switch and no new legacy warning.
Do not change that list to exempt new work. Existing correction@1 records are
not migrated or rewritten.

```sh
rig-create direction check 5 <dir> --json
```

Numbered `direction write <N>` is retired (`NUMBERED_WRITER_REMOVED`, exit 2);
current direction specs use `direction write [<dir>] --file <intent.json>` and
`record direction --from <dir> --direction specs/direction/direction.json`.
In a stored numbered post version, the input bytes live at `evidence/direction/v5.json`, schema
`rig-create/direction@1`. `provenance.config`, `provenance.direction`, and one
`outputs[]` entry all bind that same `{path,sha256}`. It is a direction output,
not a compiled model or movie. `provenance.sections.camera` and `.timing` carry
the same citations as the document. Metadata, rig bindings and citations are
not additional executable config sections. Setup-painting requirements apply
to existing build configs as before, not to this camera document.

The closed document has precisely:

| Field | Closed contents |
| --- | --- |
| `schema` | `rig-create/direction@1` |
| `rig` | `{version,model:{path,sha256}}`; accepted rig's review-package compiled model, never config-only identity |
| `take` | `{duration,loop}`; positive finite seconds and boolean |
| `camera` | `{space:"rig-world-y-up",keys:[{time,box:{x,y,width,height},easing}]}` |
| `timing` | `{keys:[{time,source_time,easing}]}` |
| `citations` | `{camera,timing}`; each `{guide,asks,quote}` or `{guide,asks,delegated:true}` |

The model path is
`derived/review/v<R>/out/check/build/skeleton.model.json`; its exact bytes must
match the corresponding review-package inventory SHA. A new write needs the
latest live accepted rig and existing handoff and signature gates. Missing
model bytes refuse; create never regenerates them. A post's `rig_version` must
match `rig.version`. Historical documents may retain their historical rig;
current authoring and direction approval cannot use a superseded rig.

Boxes describe the visible rectangle in rig world coordinates, Y up. Coordinates
are finite and sizes positive. A preview contains the box at its aspect ratio
(letterbox; do not silently crop). Camera keys number 1–256, start at zero,
strictly increase and stay in `[0,duration]`; the final box holds through the
end. Timing keys number 2–256, start at zero and end at `duration`; their take
times strictly increase, while finite nonnegative `source_time` is nondecreasing
and permits holds. It maps take seconds to source-animation seconds, without
FPS inference or a source-clip-duration claim. `loop` repeats the take clock.

Easing is exactly `linear`, `hold`, or `smoothstep`, attached to the segment
starting at the key. `smoothstep(u)=u*u*(3-2*u)` with normalized segment time;
interpolate box components/source time with that factor. The final key's easing
has no effect. No arbitrary easing, pan/zoom alternative, audio, depth, tilt,
turn, frame-index inference or extension fields exist in @1.

Citations name the actual questions `camera_depth` and `post_timing`, each with
`asks:[guide]`. `camera` and `timing` are executable plan step ids, not question
ids. Quotes are exact stored verbatim/additions fragments, including historical
or inherited answers; delegation uses the existing decided-delegation rules.
A new write additionally requires a live post-interview approval covering both
steps with matching `step_hashes`, and resolved current per-ask selections.
Pending auto/Other responses cannot produce a document. A camera marked not
applicable can supply a single fixed-box key only when its retained verbatim
is cited and the approved post plan still supplies camera/timing; timing must
be applicable. All-post-not-applicable skips post entirely. Prose is never
parsed into authored key values.

Writers validate the prospective record and every owned finding before writing,
retain unrelated pre-existing holes by code/path multiset, and reject concurrent
source changes. Documents are immutable; `project.json` is the commit point.
A lock, staged files, snapshot rechecks and rollback protect a failed publish.
This is not an atomic multi-file filesystem transaction. A refused write leaves
the record and previously published artifacts byte-identical. Source documents
and patches are literal retained POSIX paths below the selected project, without
symlinks, traversal or ignored roots. Only the explicitly bound compiled-model
path above is allowed in regenerable `derived/`. Clone it when using this gate.
A direction post on rig `vN` may read frozen idle frames under `outputs/`.
It reads `outputs/vN/idle/frames.json` only with the path and sha256 of
`versions[vN].registration.idle`, and any other file under `outputs/vN/idle/`
only with a `versions[vN].outputs` binding. The bytes stay where registration
froze them; no second copy is retained. Present bytes are verified on every
write and check. Absent bytes refuse, as the registration check refuses absent
frozen outputs, so restore `outputs/vN/` before writing or checking the post.
Parts can also read `outputs/vN/plate-assemble/rig` as a figure-mask source
when the version carries the original assemble receipt and layout.

### Review reads; create authors direction revisions

Review receives a user-designated project root and post number `N`. It reads
that version's `provenance.direction`, then exactly
`evidence/direction/v<N>.json` as `rig-create/direction@1`, validating raw SHA,
version/path binding and rig model SHA. `readDirection(dir,project,N)` is the
create reader; `direction check N --json` exposes a checked read. Review never
writes `project.json` or invokes create.

On the current path, direction revisions update the scene and direction specs
(`direction write [<dir>] --file <intent.json>`) and record the composed output
with `record direction --from <dir> --direction specs/direction/direction.json`
(using `--answers-feedback` or `--leaves-feedback` for each open numbered
direction-review verdict). Earlier numbered direction patch routes were retired
(create#271): `--direction-patch-file` (and resolving an existing
direction-patch record) refuses with `CORRECTION_DIRECTION_PATCH_FILE_REMOVED`,
and numbered `direction write` / `direction` patch flags refuse with
`NUMBERED_WRITER_REMOVED`. In `check`, an existing record with
`version.direction_origin.patch` or a correction direction patch WARNs with
`DIRECTION_PATCH_LEGACY` under `DIRECTION_PATCH_SINCE = 2026-11-19T00:00:00Z`
and is never refused or reopened.

Authored-direction descriptions use
`rig-create/correction@2`. Other correction records remain
`rig-create/correction@1`, with existing config-patch and unsupported behavior.
Its exact post source/outcome
identity is `{kind:"post",n,config,model,direction:{path,sha256}}`; config binds
the direction file, model binds the source rig's compiled model, and direction
matches `provenance.direction`. This identity is not accepted by @1.

A historical described request at direction-review may bind an authored post
to `artifact:{kind:"description"}`. Both source and stored outcome are
validated through `validateDirectionIdentity`. To resolve an eligible retained
description today, record the changed current direction and run
`correction resolve <id> --by agent --reasoning-file <file>`. The closure
binds the exact current output and retains the original historical source.
The agent's reasoning states how the changed output meets the request.

`DESCRIBED_DIRECTION_SINCE = 2026-11-06T00:00:00Z` dates existing @1 authored
direction descriptions by their original `at`. Earlier records receive
`DESCRIBED_DIRECTION_LEGACY`; contemporary records receive
`DESCRIBED_DIRECTION_REQUIRED`. Preserve history and capture the next request
through the writer. Posts without authored `provenance.direction` keep their
existing @1 declared-output identity. Rig, draft and parts identities are
unchanged. Unsupported operations remain pending.

`checkProject`, direction signoff and the acceptance writer all check the
relevant document. Handoff stays rig-only to bootstrap authoring. Review-package
stays rig-only and cannot rebind a model already cited by a direction document.
Approval cutoffs, historical evidence, human signoff and agent closure remain
separate gates.

The frozen geometric example is `templates/example-numbered/example-direction/`, including a
small staged project, exact input/result documents and a
@2 described correction. It uses invented sentences shaped like a pilot interview, not
pilot words or assets. Verify the retained bytes with
`bun scripts/check-example-numbered.ts <fresh-dir> --check`. It demonstrates
writer/contract behavior with a real installed `rigc build` of a public rectangle
probe. Its compiled local yaw slider is readable by review's `discoverTurnDials`
(`src/turn-pad.ts`, revision `c3e571db1878093b183c282b56f5eb846c1d742b`),
using core 3.2.1's `RigSliderConstraint` (`src/rig.ts`). The compiled model has
no authored camera capability; camera requests in the direction documents are
unsupported playback requests, not evidence of camera rendering or Apply.
The installed core-only build reports `A00_ROUNDTRIP_PARSE` as SKIP; this is
not a spine-core round-trip or a rendered-take claim. Recompute every recorded
file hash with `bun scripts/check-direction-fixture-hashes.ts`; entries of a
producer run stamp (`rigc-run/1`, `rig-run/1`) resolve against the stamp's own
directory.
The main filled project remains the separate zero-refusal/zero-warning example.

## Advisory intake reports

`project.intake` is optional (`spec: "rig-create/intake@1"`). In `parts`, after
a full run exists, retain the parts `head-crop-preflight` JSON and record it:

```sh
rig-create intake-report . --id crop-1 --report evidence/preflight.json --sha256 <raw-sha256> --parts-version 2.16.0 --by agent
rig-create intake .
```

This reads producer bytes and never runs a producer or verifies its pixels.
`reports[]` is append-only. Each entry keeps its id, by/at, a report binding
(path, raw sha256, spec, head_box, source_canvas, run_canvas), `measurement`
(the report's own fields copied exactly), `prediction` (`hit` or `no-hit`),
and the declared `parts_version`. Version is outside the authenticated v1
report, which does not emit a version. Correct a report with a new retained
path/id and `--supersedes <earlier-id>`; do not replace its bytes or history.
The writer validates before writing and leaves project bytes unchanged on
invalid input. Copied fields are checked against the bound report, never
against a fresh computation.

A HIT is any reported `layers[].sides.top_px`, `left_px` or `right_px` > 0.
Keep the per-tag counts, including zero rows and separate `bottom_px`.
Corners count on two sides; summed edges are incidences, not unique pixels.
Preflight counts native full-run alpha > 8 **before ghost cleanup** and
retains registration and canvas identity. `ASSEMBLE_CROP_CLIPPED` counts
alpha ≥ 128 **after ghost cleanup**; it is a separate instrument. Never
compare or substitute their numbers. Intake only stores the preflight
instrument; downstream outcome labels stay in evidence receipts, not an
in-project label ledger. Missing labels remain unknown, never negative.

Everything about persisted intake is advisory: HIT, absent choice, malformed
record or unavailable report bytes cannot refuse signoff, acceptance or
handoff. A retrospective over three pilots fired on all three; only one had
a labelled positive and none a labelled negative. This shows firing, not
ability to discriminate. The threshold stays > 0; it is not an approval gate.
The filled example does not adopt intake and keeps zero warnings.

Colour-adjacent ground and ground enclosed between strands are
**known-not-predicted** notes in the guide/intake output only (two rounds of
a model sweep on a pilot did not separate them), with no threshold or warning.
Silhouette stepping, source-vs-final alpha classes, patchwork runs and
versioned dark retention need post-assemble outputs and are excluded.

### Targets of review signatures

Numbered `signoff rig-review` / `signoff direction-review` and `--version` are
retired (`NUMBERED_WRITER_REMOVED`, exit 2); current review signatures bind
`current.parts`, `current.rig` and `current.direction` via `--owner-chat`.
`check` and `handoff` continue to validate stored numbered `signoffs[]` targets
read-only under the rules below. When a reopen or amendment of `rig-review` or
an earlier stage left no live numbered rig version accepted, `handoff` refuses
with `RIG_VERSION_UNACCEPTED`, naming the lapsed acceptance and its `reopens[]`
or `amendments[]` entry.

Each signature records `target.version` and `target.verdict`, the literal
`versions[i].verdicts[j]` path of the accepted verdict. A rig review adds
`target.review_package = {path: "versions[i].review_package", sha256}`. Its hash
is SHA-256 of UTF-8 `JSON.stringify(sorted({config, files}))` from the inline
package record. Keys sort recursively, arrays retain order, and `from` and
`open` are excluded. Package checks still resolve the retained files on disk.

An adopted authored direction adds `target.direction = {path, sha256}` from
the version's `provenance.direction` and the retained document bytes. A post
without an adopted document instead adds `target.post_config`, copied from
`provenance.config`. Exactly one is present. The latter is compared with the
version's current binding, while existing provenance checks own file reads.
Writers validate targets before writing. Refusals leave project.json identical.

From `SIGNOFF_TARGET_SINCE = 2026-11-06T00:00:00Z`, missing and stale targets
refuse as `SIGNOFF_TARGET_MISSING` and `SIGNOFF_TARGET_STALE`. Earlier signatures
receive one corresponding `_LEGACY` warning each. Amendment lapse rules continue
to apply to these approvals.

Pre-interview rig versions bind `target.outputs = {path: "versions[i].outputs",
sha256}` using SHA-256 of UTF-8 `JSON.stringify(sorted(outputs))`. A declared
`outputs_lost` refuses signing because nothing survives to bind. Any target has
exactly one of `review_package`, `outputs`, `direction` or `post_config`.
The operative verdict is the last human, non-provisional verdict for that
review stage. It must be accepted, and the target must name that exact verdict.
A later human bounce makes the earlier bound acceptance stale.


## Scene composition and direction@2

On the current path, `scene write [<dir>] --background <path> [--foreground <path>] [--background-rect x,y,w,h] [--foreground-rect x,y,w,h] [--animation <name>] --citations-file <file>`
and `scene write [<dir>] --compose-scene <file> [--animation <name>]` write
`specs/direction/scene.json` (`rig-create/scene@2`), binding `current.rig` and
`current.motion` before `direction write` and `record direction`. Numbered
`scene write --rig <n>` is retired (`NUMBERED_WRITER_REMOVED`, exit 2), while
`check` continues to validate stored `scenes[]` entries `{n,path,sha256,at,by}`
and immutable `evidence/scene/s<N>.json` documents (`rig-create/scene@1`)
read-only. Stored agent entries carry `by:"agent"`, authorized by the ingested
`post_composition` choice or its decided delegation; earlier human-authored
scenes retain their existing validation with no contract date or extra warning.
Unreferenced files are ignored, the latest entry is current, and existing
documents stay byte-identical.

The closed document contains `schema`, `n`, `rig`, `frame`, `plates`, `layers`.
`rig` contains `version`, `acceptance`, `model` and `animation`.
`acceptance` retains `signoff:{stage:"rig-review",checkpoint:null,at}`,
`verdict` and `review_package:{path,sha256}` from the live signoff target.
`model` is the accepted package's compiled `{path,sha256}` binding.
The writer selects `animation.name:"idle"`. `animation.frames` is present
exactly when the version declares `registration.idle`, and equals that binding.
Each SHA-256 binds raw file bytes.

`frame.space` is `rig-world-y-up`. `frame.stage` copies the compiled model's
stage field for field. Plate `rect:{x,y,width,height}` uses rig world units
and its bottom-left corner. The selected `value` (or delegated decision value)
must contain `scene:{background:{path,rect},foreground?:{path,rect}}`. The writer
derives omitted rect flags from that exact map; supplied roles, paths and rects
must match it exactly. It never infers placement from prose, a singleton input
or the stage. Rects may extend past the stage and require uniform scale within
relative 1e-9. Exact choice equality applies even within that scaling tolerance. Plate `width` and `height`
come from PNG IHDR. Declare one background and at most one foreground, with
distinct paths and hashes. `layers` is `["background","rig"]` or
`["background","rig","foreground"]` accordingly. A declared foreground
is validated fully.

The citations file is a map of the declared roles to
`{guide:"post_composition",asks:["post_composition"],quote:"recorded words"}`
or the same citation with `delegated:true` replacing `quote`.
Each plate stores this human designation, its path, sha256, pixel size, rect,
and `registered:{kind:"input"|"derived",ref:"inputs[i]"|"derived[i]"}`.
Inputs must match by path and hash. A derived registration requires every
`prepared-input` source/sources hop to match by path and hash and terminate
in registered inputs. Missing result hashes and cycles refuse.
Register a plate with `input add` before `scene write` names it. New agent
scenes require input-writer metadata `{path,sha256,bytes,origin,at}` for raw input
candidates, or a bound `rig-parts-plate-receipt/1` for derived candidates. A
legacy input must be registered under a new source name with
`input add <path> --origin …`, then selected in a `post_composition` choice
recorded with `interview-answer post_composition --owner-chat`. Missing, stale or
mismatched authority refuses before the project append. Quotes must cite the
current ingested answer; historical answers remain available to historical
scene readers. Composite preview presentation remains tracked in
[Review #482](https://github.com/rig-c/review/issues/482); writer/checker success
is not visual acceptance.

`rig-create/direction@2` keeps @1's camera, timing, take and citations and adds
required `scene:{n,path,sha256}` equal to a committed scene entry. Its rig and
model equal the scene's. Camera boxes and plates share rig-world-y-up units.
Current authoring and the current live post must cite the latest scene.
With no live post, no scene is current.
SCENE_RIG_STALE, lapsed-signoff SCENE_ACCEPTANCE_STALE and
DIRECTION_SCENE_STALE share one currentness gate. Every committed scene
retains its historical human acceptance and matching review-package identity,
plus all schema, file, model, animation, frame, plate, registration and citation
checks. Amendments and historical reopens preserve these records. The next accepted rig
gets a new scene number.
Post identity gains `scene:{path,sha256}`. Patches retain their existing
whole-section schema, so a scene change is a new post.

Existing direction-contract@1 adoption is preserved. Grandfathered posts
need no document and bypass both direction schemas. Historical @1 documents
remain readable. Earlier @1 posts warn with DIRECTION_SCENE_REQUIRED.
Posts from DIRECTION_SCENE_SINCE require @2. The parent finalizes the one
exported cutoff to the implementation's UTC landing day before merge and
checks every live pilot for new same-day refusals.

### Scene option context

A post option set uses a `scene`, `current-rig`, `adopted-rig` or numbered `rig`
context. Once `current.rig` is recorded, run `rig-create next <dir> --json`
and copy `post_option_context` into the option set's `context`.
The `adopted-rig` kind is
`{kind:"adopted-rig", target:{subject:"current.rig", record_sha256, files_sha256}, run?:{path,sha256}}`,
where `record_sha256` hashes compact recursively key-sorted `current.rig` JSON
and `run` copies `current.rig.run` when present. The numbered `rig` kind
([INTERVIEW.md](INTERVIEW.md)) copies the accepted rig's recorded config binding
`{path,sha256,bytes}`. Older bindings may omit the byte count.

1. **Entries.** `project.scenes[]` is append-only. Each entry is exactly
   `{n,path,sha256,at,by}`: `n` counts from 1 in array order, `path` is
   `evidence/scene/s<n>.json`, `sha256` is the SHA-256 of the file's raw bytes
   in lowercase hex, `at` is a UTC ISO time ending in `Z`, and `by` is `agent`
   for new scenes or a retained human identifier for historical scenes. The documents are immutable `rig-create/scene@1`.
2. **Reference.** The context is `{kind:"scene",scene:{n,path,sha256}}`: the
   entry without `at` and `by`.
3. **Selection.** At an instant *t*, the candidate is the last `scenes[]`
   entry whose `at` ≤ *t*. Earlier entries are never selected.
4. **Currentness.** The candidate applies only if it is current at *t*.
   Its document must match `sha256`, carry the entry's `n` and have the closed
   scene@1 shape. Then the scene currentness gate (`SCENE_RIG_STALE`,
   `SCENE_ACCEPTANCE_STALE`) runs on the records dated at or before *t*:
   `signoffs[]`, `versions[]` and their `verdicts[]`, `reopens[]` and
   `amendments[]`. Undated entries are left out.
   - `rig.version` is the latest live accepted rig, and no live rig version
     has a higher `n`.
   - `rig.acceptance` equals the latest live rig-review signoff
     (`checkpoint:null`) whose target names that version: its
     `{stage,checkpoint,at}`, `verdict` and `review_package`.

   No live post is needed. With no applicable scene, a project with `current`
   uses `adopted-rig` when `current.rig.adopted` is set and `current-rig`
   otherwise, and a numbered project uses `rig`. For the numbered `rig`
   context, missing live rig acceptance or signoff at *t*, for example after a
   rig-review amendment or historical reopen, refuses `INTERVIEW_OPTIONS_STALE`.
   An unreadable, changed or malformed scene candidate refuses
   `INTERVIEW_OPTIONS_STALE` instead of falling back.

   The closed scene@1 shape in this rule is exactly the structure below.
   "Closed" means the listed keys must be present, optional keys may be
   present, and no other key is allowed. A text value is a string with
   non-blank content. A count is a positive safe integer. A hash is 64
   lowercase hex digits. A path is a relative `/`-separated text with no empty,
   `.` or `..` segment, no leading `/`, no backslash and no drive prefix. A box is
   closed `{x,y,width,height}` with number values. A binding is closed
   `{path,sha256}`.

   | Object | Keys (optional in brackets) | Values |
   | --- | --- | --- |
   | document | `schema`, `n`, `rig`, `frame`, `plates`, `layers` | `schema` is `rig-create/scene@1`; `n` is a count; `plates` is a list; `layers` is a list of strings |
   | `rig` | `version`, `acceptance`, `model`, `animation` | `version` is a count; `model` is a binding |
   | `rig.animation` | `name`, [`frames`] | `name` is text; `frames` is a binding |
   | `rig.acceptance` | `signoff`, `verdict`, `review_package` | `verdict` matches `versions[<i>].verdicts[<j>]`; `review_package` is a closed `{path,sha256}` with text path and a hash |
   | `rig.acceptance.signoff` | `stage`, `checkpoint`, `at` | `rig-review`, `null`, and a readable date text |
   | `frame` | `space`, `stage` | `space` is `rig-world-y-up`; `stage` is a box |
   | each plate | `role`, `path`, `sha256`, `width`, `height`, `rect`, `registered`, [`citation`] | `role` is `background` or `foreground`; `path` is a path; `sha256` is a hash; `width` and `height` are counts; `rect` is a box; `registered` is closed `{kind,ref}` with `kind` `input` or `derived` and text `ref` |
   | `citation` | any of `guide`, `asks`, `quote`, `delegated` | a string, a list of strings, a string, and a boolean |

   A plate's file bytes, PNG size, registration chain, rect scale and
   citation wording, the layer order and the role count are validated when
   the scene is written and in the full scene check above. They are not part of
   this option-context gate, so a reader of option contexts doesn't have to
   reproduce them.
5. **Freshness.** Fresh `current-rig` sets bind any live rig-review approval
   and the sealed current rig, producer run and config; fresh `adopted-rig`
   sets check the adopted rig's recorded file inventory and `built_from`
   bindings and bind its target and optional producer run. Historical answered
   `current-rig` and `adopted-rig` sets are checked against their own sealed
   context (and matching owner relay when `signoff_at` is present). The numbered
   `rig` and `scene` rules are as follows.
   - The context is recomputed at `drafted_at` and again at the selection or
     decision time, and both must equal `set.context` exactly. A writer uses
     now. `check` uses the answer's or decision's `at`, and `drafted_at` for a
     pending set. A later scene, or a later live rig version, makes a
     scene-kind set `INTERVIEW_OPTIONS_STALE`.
   - A `rig`, `current-rig` or `adopted-rig` set is recomputed at selection
     time with `scenes[]` ignored, so no later scene makes it stale.
   - A reopen or amendment of a stage at or before the set's stage, dated
     after `drafted_at` and at or before that time, refuses
     `INTERVIEW_OPTIONS_STALE`.
   - The file at `scene.path` must be a literal project-relative regular file
     whose raw bytes match `scene.sha256`.
6. **Contract date.** A scene-kind set drafted before
   `SCENE_CONTEXT_SINCE = 2026-11-08T00:00:00Z` that is stale only under
   rule 4 is checked under the rule of its day, where the latest scene
   applied whether current or not. It warns `INTERVIEW_OPTIONS_SCENE_LEGACY`.

### Publication and review read boundary

Publication (#184) retains and raw-byte-seals the scene document, its model,
plates and optional frames as `files[]` rows using the scene's hashes.
Every texture page needed by the model is retained and sealed through the
existing review-package inventory or published files[]. The scene adds no
page field or second hash domain. Parts keep their manifest and image seals.
`projectHash` seals raw project.json bytes in rig-review-job-source/2.

Review selects the scene from the retained project, an option context or
direction document and resolves it against that publication's retained
project root. Every dependency is read from that same snapshot.
The files[] inventory does not select a scene.

For viewport `(vx,vy,vw,vh)` and scale `s`, Canvas projects a plate by its top
edge. Destination left is `(rect.x-vx)*s`, top is
`(vy+vh-rect.y-rect.height)*s`, width is `rect.width*s`, height is
`rect.height*s`. Foreground is optional. Review #482 owns that consumer
change and the inspection camera default. Create performs no rendering.

## Corrections through Review feedback

For config corrections, `--feedback-file`, `--applied-feedback` and
`--patch-file` now take the Review package argument to `rig-review feedback`,
with `--item` or `--feedback-id` selecting the saved item. create passes that
argument unchanged from the project directory and records the CLI argv.
`--patch-file` selects the patch embedded in that applied item. A downloaded
preview patch that Review has never applied has no API source. For example,
a proposed config-patch JSON with no saved applied item must first be applied
and submitted through Review before create can record it.

create stores the exact stdout at `evidence/review-reads/<sha256>.json`.
The correction artifact's `review_read` contains `route: "cli"`, `argv`,
`stdout: {path, sha256}` and `tool: {name, version}`. The `feedback.file`
binding names those same stdout bytes. A version's `review_origin` uses
`review_read` and `feedback` with the same bindings. `check` consumes these
stored responses and does not invoke Review. Records before
`REVIEW_READ_SINCE` without a receipt get `REVIEW_READ_LEGACY` and preserve
their history without opening producer-saved session or patch files.

The field inventory used synthetic declared applied/2 through Review's
browserless session PUT. Producer Apply was outside this inventory. The inventory confirmed
`patch`, `patchSha256`, `configHash`, `modelHash`, `check` and `files` survive
`feedback --format json`.

### Recording interview picks from a standing job

Interview questions are asked in chat and recorded with
`interview-answer --owner-chat`. `interview-answer --from-review` and `--batch`
are retired (`SIGNOFF_FROM_REVIEW_REMOVED`, exit 2), while `check` continues to
validate historical `interview-picks` receipts already stored in
`project.json.review_acts`. `--why-file` still supplies the exact reason for a
member override. The removed `--picks-file` flag refuses with
`INTERVIEW_PICKS_FILE_REMOVED`. Earlier answers remain valid.

## Model-free record publication

`readRecordPublished({root, record, result, phase})` in `job-publication.ts`
implements create's local boundary for review#561 CP1. `record` binds the
literal `project.json` path and its raw-byte `sha256`. `result` is either
`{kind: 'option-set', questionId, setId}` or `{kind: 'plan'}`. Reader `phase`
is `'inventory' | 'retained'`. A retained request also passes `parts`, the
identity the inventory phase returned. The optional second argument is the check
instant in epoch milliseconds, defaulting to the current clock.

The return value has exactly `{label, parts, inputs, files, plan, subjects}`. An
option context has `plan: null` and `subjects: []` (publishing the option set
and its images for viewing and comments without asking for a pick act). A plan
context has ordered `{id, hash}` step identities and `subjects: []`.
Identifiers must fit the
review record-id domain of 1–128 ASCII letters, digits, dots, underscores
and hyphens, starting with a letter or digit. The reader identity is
`rig-create/publication-reader/2`. Create opens new hosts in
`record-and-package` mode. Package and record publications share the host
identity and owner link. Record publications use the V3 symbols and types
exported by the release-pinned Review 5.6.0.

Eligibility comes from the one `checkProject` call with `readOnly: true`.
Its effective stage must match the requested option set's stage. The plan
reader preserves the context of stored publications with an empty subject
list. Older publications could offer stage signoffs and checkpoint subjects
for an enabled `at-checkpoint` step. Checkpoint signoff writing was retired
in 3.0.0, and `check` still validates the stored receipts. Warnings remain
eligible, and publication HOLEs refuse publication.

`inputs` projects every declared input to `{path, sha256}` in project-input
order and rehashes its bytes. `files` seals the record, inputs and selected
option/context evidence, and every project file the check read. Plans include
current answer evidence for every displayed step's declared basis and retained
parts/structure approval evidence. Signoff eligibility uses the existing answer-selection and
rigging-context readers. Plan step hashes use `stepHash`.

Every path is literal and project-relative. Duplicate declarations within
a list and conflicting hashes for a path refuse. Identical references share
one file row. The file list is unique by path and sorted by JavaScript
string comparison. Both phases verify closure bytes before the official
check and write nothing, create no lock and perform no intent recovery.
Default `checkProject` calls keep their existing recovery behavior.

The check's reads come from `checkProject(..., { recordReads: true })`: the
check modules read project files only through the recorded reader in
`src/check-reads.ts`, which returns each file the check opened, stat'ed,
resolved or listed as `{path, sha256}`. The job's private outbox and
`node_modules/` are not record files and are not recorded. A retained root
holding exactly `files` therefore gives the check the same bytes, and the
retained phase returns the inventory phase's context. A test-only strict mode
(`tests/strict-reads.ts`) throws `CHECK_READ_UNRECORDED` when a check module
reads a project file around the recorder; every committed example runs
through it.

The check's waypoints come from the `@rig-c/parts` it loads, which no
project file seals. `parts` is that package's `{name, version, integrity}`:
the installed version and the integrity that `bun.lock` and
`package-lock.json` beside the install record for it, each lockfile that
exists. Only the parts entry is read, never a whole-lockfile hash, so an
unrelated dependency bump leaves the closure valid. A missing or
disagreeing entry refuses `JOB_RECORD_PARTS_LOCK_MISSING`. In the retained
phase the reader compares the sealed identity with the host's parts, the
ones the retained check loads, before it seals the closure files. A difference refuses
`JOB_RECORD_PARTS_MISMATCH`, naming both versions; the remedy is to rebuild
the project on the host's parts or to run the check where the sealed
version is installed.

After its seals pass, a retained-root check refusal produces
`JOB_RECORD_CLOSURE_INCOMPLETE`, carrying structured `details` containing
only the check's finding codes and record paths. It fires only when the
retained root lacks or changed a closure file. An option-set request for a
question with no pending set refuses `JOB_RECORD_SUBJECT_INVALID` in both
phases.
Collection members bind their collection interview closure into a
project-relative artifact with
`rig-create collection-binding [<member dir>] [--out <path>]` (default
`evidence/collection-binding.json`) and record `collection_binding` in
`project.json` (`{ path, sha256, spec: "rig-create/collection-binding@1", collection_sha256 }`).
The binding file seals the raw `../../collection.json` `sha256`, the full
collection `interview` (`questions`, `framing`, `waypoints` and `post.items`,
preserving `history[]` so `basis: "overridden"` checks verify
`collection_answer_at` in isolated retained roots), and the member's resolved
`inherited_answers`. A member without a valid, up-to-date `collection_binding`
refuses with `JOB_RECORD_COLLECTION_EXTERNAL`.


## Parts-review receipt selection (create#267)

This section supersedes earlier saved-verdict command examples and evidence
requirements in this document.

`parts-review` and `signoff parts-review --draft` are retired
(`NUMBERED_WRITER_REMOVED`, exit 2); on `current.parts`, prepare
`structure-snapshot` and relay any owner chat sign-off via `--owner-chat`.
In stored numbered records, a `parts-review` signoff's `draft_id` selected the
latest parts-verdict receipt for that draft in `review_acts` ledger order, while
`structure-snapshot --draft <id>` only reads the draft/config and does not
require or select a verdict. Both CLI-read and act receipts participate,
hash-bound and validated through the same reader in `check`. The signoff retains
its selected response binding and spec; a later response does not replace that
historical binding, and the latest changes-requested gate still applies. The
removed `--evidence` and `--verdict` flags exit 2 with
`PARTS_VERDICT_FILE_ROUTE_REMOVED` before writing.

Signatures before `PARTS_VERDICT_RECEIPT_SINCE` retain their legacy file
bindings and WARN with `PARTS_VERDICT_FILE_LEGACY`. Check never opens their
review-saved files. New signatures require a recorded API receipt.

The review package is not compared with the approved parts (#981).

Historical response checks keep the existing `DRAFT_RIG_UNAVAILABLE` warning
when ignored draft artifacts cannot be read. The retained API response remains
hash- and spec-checked. New writers require the source bytes before recording.
The examples query the pinned Review CLI, so a Review pin bump regenerates
these responses and their dependent example bindings.

## One artwork, one project, and the fix ledger (create#285)

One artwork is one project for its whole life. A new project is for a different
painting or a different rig kind. A redo, a new source ladder, new seeds, a new
tool version or a new parts route is a new version in the same project. Only
recorded drafts and versions count as versions; any other build is an
experiment.

`rig-create init <dir> --painting <file> --origin <words>` copies the painting
into `inputs/`, registers it as the first input and declares its path in
`project.painting`. It refuses with
`INIT_ARTWORK_EXISTS` when a `project.json` directly under `--projects-root`
(default: the new project's parent folder) has an input with the same sha256.
`--same-artwork-reason <file>` allows it, and the new record keeps
`same_artwork: { reason, at, projects }`. init without `--painting` is unchanged.

The fix ledger lives in `project.json.fix_ledger`, so a restart or a new build
cannot drop an accepted fix unnoticed. `ledger add <id> --by <who> --check <check
id> --bar <text> --note <ref> --verbatim-file <file>` records one owner fix
with a `corrections[<id>]` reference, the owner's exact words from that
correction, an opaque check id and the bar. New `versions[v<n>].verdicts[<i>]`
note references were retired in 3.0.0. `check` still reads those stored
ledger entries and their quoted words.
`ledger retire <id> --by <who> --reason-file <file>` retires it with a reason.
A retired row stays in the ledger.

The pixel checks are the project's own script. create binds its report and does
not run or reproduce a check. Historical `drafts[]` entries bound a
`rig-create/fix-ledger-report@1` report (`draft-rig` is retired; see
`record parts --ledger-report` below for current builds):

```
{"schema": "rig-create/fix-ledger-report@1",
 "build": {"dir": "<as given>", "manifest_sha256": "<sha256 of the build's parts.json>"},
 "script_sha256": "<sha256 of the check script>",
 "rows": [{"id": "T1", "result": "pass|fail|unmeasurable", "measured": 3, "bar": "<text>", "reason": null}]}
```

The report stays under the project outside ignored roots, for example
`evidence/fix-ledger/`. Build identity is `build.manifest_sha256` against the
draft's bound `parts.json`; `build.dir` is not identity. Extra keys in a row
are allowed. Stored drafts record `ledger_report { path, sha256, spec }`,
`fixes_against`, `fixes` and optional `known_regressions [{ id, reason }]`:

- The report must cover every live row (`DRAFT_LEDGER_INCOMPLETE`).
- A row the previous draft passed must pass again. `fail`, `unmeasurable` or a
  missing row is a regression (`DRAFT_LEDGER_REGRESSION`), unless
  `known_regressions` names `{ id, reason }`. A known regression stays owed on
  any subsequent draft in `drafts[]`.
- `fixes` lists the live rows this report passes that the last draft a person
  saw did not. That draft is the latest earlier one with a parts-review
  receipt, else the previous draft.

Stored drafts that recorded reviewer-accepted machine failures carry
`accepted_failures [{ id, result: "fail", measured, reason }]` alongside
`ledger_report`, copying the producer's `measured` JSON value (including `null`,
or omitting `measured` when the report omits it), including for report-only rows
and when the predecessor had no report. `check` shows the FAIL and its reason,
while live regressions still require a matching `known_regressions` entry.

For a producer-backed `current.parts`, use `record parts --ledger-report
<file>` with the same report schema. The file path is relative to the project.
Keep a separate report for each build under a retained path such as
`evidence/fix-ledger/parts-rebuild.json` so the writer can still verify the
previous report. `current.parts.ledger.report` stores `{ path, sha256, spec }`.
The report's `build.manifest_sha256` must match the
`outputs/parts/rig/parts.json` entry in `current.parts.files[]`.

`current.parts.ledger.replaced_passed_rows` stores the sorted IDs that passed
in the previous verified current report. The first binding stores `[]`.
At `current.parts.at`, every live ledger row needs a result and every live row
in `replaced_passed_rows` must still pass. `record parts` requires the report
when a row is live or the current parts being replaced have a ledger binding.
`check` warns about a missing report on older current parts with live rows and
refuses it from `CURRENT_PARTS_LEDGER_SINCE`. Adopted parts keep the numbered
ledger contract.

The frozen numbered example records the v1 bounce's lantern fix as row `T1` and a later
draft, `lantern`, with a synthetic passing report
(`templates/example-numbered/evidence/fix-ledger/lantern.json`).

`rig-create restart [<dir>] --by <human> --owner-chat <words file> --said-at <ISO> --relayed-by <operator>`
starts the record again at v1 when the owner orders it. Supply the owner's exact
words, the time they said them and the operator relaying them. The legacy
`--reason-file` option conflicts with `--owner-chat`.
Restart writes the record `init` writes, with
no versions, drafts, signoffs, plan, answers or review acts. It keeps the name,
title, `owner`, `painting`, `same_artwork`, `inputs[]` and `fix_ledger` with every row, and appends
`restarts[] { at, by, reason, previous_record_sha256, source, said_at, relayed_by, dropped_additions }`.
The owner's exact words populate `reason`. create does not keep
the earlier `project.json`; git history holds it, so restart refuses before it
writes unless `project.json` is committed: tracked and byte-identical to its
version at HEAD. create's writers don't commit, so commit `project.json`, then
restart.

Restart prints how many free-text answer additions it drops and lists each
one's path and source. Each `dropped_additions` row gives the item, path in
the earlier record (including answer history), source, author (`by`),
timestamp (`at`), optional `review_act` and SHA-256 of the exact UTF-8
words (`verbatim_sha256`). Missing source, author or timestamp is recorded as
`null`. In JSON mode, stdout is the restart entry, including these rows.
Use `previous_record_sha256` and the row path to locate the words in the
committed record. Earlier restart entries may omit the list.

To record recovered words on a restarted project, draft and register an option
set with `interview-options <id> <dir> --file <set.json>`, relay the owner's
answer with `interview-answer <id> <dir> --owner-chat ...`, and relay the plan
approval with `signoff rigging-interview <dir> --owner-chat ...`. Run
`rig-create interview --check <dir> --json` before citing the answer.

Before writing, restart also re-validates every input with the input writer's checks. A kept part set
(inputs under `<set>/parts/*.png` or `<set>/parts.json`) must keep its
`parts.json`, its PNGs and its rig (`rig.json` and `mesh_report.json`). The
first draft after a restart has no predecessor, but it covers the whole
ledger, so the inherited fixes are checked on day one. A restarted record
checks the same as a fresh `init` record: the same codes, which include the
open interview's `INTERVIEW_INCOMPLETE` refusals, and 0 warnings. Codes are in
[CHECKS.md § Fix ledger, ledger reports and restarts](CHECKS.md#fix-ledger-ledger-reports-and-restarts-create285).

## Deriving the next moves: `rig-create next` (create#329)

`rig-create next [<project dir>] [--json]` is a read-only command that derives
the project's next moves and whose they are from `project.json`:

- **Derived, never guessed.** Each item comes from a record field: `stage` and
  its exit requirement, open `plan.steps[]` and their `status`, lapsed
  approvals (`reopens[]` and `amendments[]` lapse lists), pending review jobs
  and `review_acts[]`, bound inputs and drafts, and the current `check`
  findings. Each item names the `field` it came from and what the record
  `awaits`. When required authored input is not yet in `project.json`, the item
  names the missing record field in `unanswered_by_record` and does not guess.
- **Role ownership.** Every move names `role`:
  - `agent`: a complete, runnable `rig-create` command the agent may run now.
  - `producer`: a command of a pinned package (`rig-parts`, `rigc`).
  - `human`: an owner-chat question or relay of what the owner actually said.
- **Local commands.** Fill in any named placeholders, then paste the command
  shown by `next` or `job acts`. When an executable is available locally,
  the command uses `bun x --no-install` inside a subshell scoped to the
  named project or collection. This also works for compound commands, so
  you can paste them from another folder without changing your shell's
  directory or PATH. Tools without a local executable use the bare name.
  In `next --json`, the move's primary `command` is the copyable form.
  When local-tool rendering changes it, `runnable_command` is an alias
  with the same value. Likewise, `bust_landmark_commands` is the primary
  list of bust landmark follow-ups, and `bust_landmark_runnable_commands`
  is an identical alias when rendering changes any entry. For
  `job acts --json`, use the act's `runnable_command` when supplied.
  Run them with the project's declared Create release. The pin in
  `package.json` describes the install and scoped tool commits record the
  tool's version. Record writers refuse with `CREATE_WRITER_OLDER_THAN_PIN`
  if the exact declared release is newer than the running Create. `next`
  and `interview --check` still report this as a pin warning. Previously
  published binaries may still write a project with a newer pin. If one leaves an uncommitted change, `next` can offer
  `history baseline` to preserve the reviewed bytes, and a writer whose
  paths overlap the edits reports `PROJECT_COMMIT_DIRTY`. Recognized legacy
  `stage_values` lists still pass the check. An unrecognized list gives
  `STAGE_VALUES_STALE` and the next `advance` or `step-status` write
  refreshes the list.
- **Show current work.** Publish the current parts, rig or direction into the
  standing [Review job](LIVE-REVIEW.md#the-live-review-loop) for viewing and
  comments. Ask the composition question in chat and use the relay move
  from `next` with the exact set and option identifiers.
- **Read next in the same stage.** After each writer or producer, read it
  again before advancing. In `direction` it gives the remaining work after
  each pick, then the compose and record commands.
- **Current outputs.** When a numbered output can be adopted, `next` can
  offer `record <kind> --adopt`. Otherwise follow its staging guidance for
  `outputs/<kind>.next` and the matching current writer.
  Canonical motion needs a canonical rig, and canonical direction needs
  both a canonical rig and canonical motion. When one of those inputs
  is adopted, `next` guides its rebuild before offering the dependent
  producer command. Stale outputs get upstream-first rebuild guidance
  and block dependent moves, including adoption of downstream missing
  kinds. Blocking refusals take precedence over output recording.
  For a stale canonical Parts assembly with verifiable inputs and effective
  options, the move reserves a fresh `outputs/parts.next`, assembles with the
  bound config, runs `check-parts`, and records the checked output. This is a
  config-driven rebuild. The assemble receipt does not store its exact
  command line. Obtain separately supplied requirements before repeating
  their gates. Unverified overrides, requirements-dependent outputs, and
  occupied staging paths need operator input before a rebuild is offered.
- **Refusals come first.** When `check` reports refusals (or publication holes),
  `next` lists each in `refusals[]` with its `CHECKS.md` remedy (`fix`) before
  any forward move. A project with a blocking refusal has `moves: []` and
  `awaits: []`.
- **Work rows.** At an interview stage, `next` lists the executable rows
  still needed for the covered guides. Fill in the authored fields from
  the current step plan, record the rows and read `next` again.
- **Resuming.** While paused, `next` offers to resume to the recorded stage.
- **Read-only and deterministic.** `project.json` and the project tree remain
  byte-identical. At acceptance, `next` exits `0` with `accepted: true`.
  A current project with a fresh recorded rig gets a handoff move. A numbered
  project gets `moves: []`.

`--json` emits a `rig-create/next@1` document:

```json
{
  "schema": "rig-create/next@1",
  "project_id": "<project.name>",
  "stage": "<canonical project stage>",
  "effective_stage": "<canonical effective stage>",
  "accepted": false,
  "refusals": [
    {
      "code": "<CHECK_CODE>",
      "field": "<record path>",
      "message": "<finding message>",
      "fix": "<CHECKS.md remedy>"
    }
  ],
  "awaits": ["<awaited record target>"],
  "moves": [
    {
      "role": "agent|producer|human",
      "field": "<source record field>",
      "awaits": "<awaited record target>",
      "command": "<complete runnable command or null>",
      "runnable_command": "<same command, present when local-tool rendering changed it>",
      "act": "<description of the move>",
      "lapse": {
        "code": "REOPEN_SIGNOFF_LAPSED|REOPEN_VERDICT_LAPSED|AMENDED_STEP",
        "source_field": "reopens[0]",
        "target_field": "signoffs[2]",
        "message": "<warning message>"
      },
      "unanswered_by_record": "<missing record field when not derivable>"
    }
  ]
}
```


### Retained checkpoint withdrawals

Earlier releases wrote `plan.checkpoint_withdrawals[]` through
`plan checkpoint-withdraw`, retired in 3.0.0. Each stored entry retains the
`rig-create/checkpoint-withdrawal@1` schema, original step and its hash,
replacement generation, operator, date, reason and exact owner words.
The checker still resolves the original step and generation for recorded
progress events. The current writer moves an unfinished legacy step to
`done` with `step-status` and leaves the stored history in place.

### Operator amendment of an execution bar

`plan bar-amend <id> [<project dir>] --by <operator> --reason-file <file>
--quote-file <file> --bar-file <file>` appends an optional
`plan.bar_amendments[]` entry with exactly these fields:

```json
{
  "schema": "rig-create/bar-amendment@1",
  "step": { "id": "geometry", "phase": "rig", "bar": "Original source-bound bar.", "status": "pending" },
  "sha256": "<original stepHash>",
  "generation": 0,
  "amended_bar": "<exact bar-file text>",
  "by": "<operator>",
  "at": "<ISO timestamp>",
  "reason": "<exact reason-file text>",
  "verbatim": "<exact quote-file text>"
}
```

`step` retains the complete original object; the shape above abbreviates its fields.
`generation` counts retained replacements for that step id. The amendment applies
only to the exact current original hash and generation. A later revision does
not inherit it, even when the original text is restored. Historical amendments
remain bound to their retained original version. A malformed journal grants no
partial policy and refuses check; a future entry is invalid at check's instant.
Absence of this optional journal preserves existing behavior.

This operation requires one unfinished step in its current execution stage and
nonempty strict UTF-8 input files. The files retain BOMs, whitespace and final
newlines. Their contents are checked before and within the bound-job and plan
locks and again before commit. Identical retry inputs preserve project bytes,
inode and modification times; changed inputs for an already-bound amendment
refuse. The original step, every approval hash and signature, checkpoint policy,
and historical act receipt remain unchanged. Normal signed-step revision guards
still apply.

The operator records an explicitly authorized quoted policy here, without a new
human act or signature. This authority is specific to bar amendment; it does not
permit other human decisions outside Review. The effective bar supplies the
existing warning-only appearance wording lint. Create does not interpret English
bar text as an automatic producer measurement or proof of completion. Normal
done, next and advance retain their existing checks and producer-report contracts.

## Updating a project's release pins

On a project upgrading from Create 2.0.x or earlier, preserve uncommitted
pre-2.1 changes first with
`npx -y @rig-c/create@<running version> history baseline <dir> --by <operator>`,
then run `packages upgrade` (the installed 2.0.x `rig-create` binary has no
`history` command).

For every upgrade, run the target Create release's executable with
`npx -y @rig-c/create@<version> packages upgrade [dir] --by <operator>`, where
`<version>` is the release you want to upgrade to. Upgrade before opening a record
ask on a host whose parts release differs from the project's. The writer moves
`dependencies` for core, create, parts and review to Create's release pins, using a
staged `bun install --ignore-scripts`. No manual `bun add` is needed. The
record publication contract compares parts only; core, create and review still move
with Create's complete release pin set. Missing pins are recorded as `null`.

The writer appends `package_upgrades[]`, with `by`, `at`, `packages` (each entry
has `name`, `from`, `to`) and `lock_sha256` (the installed lockfile's sha256).
It preserves literal manifest and record bytes outside those fields and the moves below. The
lockfile and install are regenerated; lifecycle scripts are not executed.
It never downgrades. Local and workspace dependencies are refused because
staging would change their base.

The same write moves the record's bookkeeping to the installed parts. It
changes the `@rig-c/parts <version>` in `interview.question_set` to the pinned
version. It also regenerates each record waypoint's `config[]` whose set differs
from what the installed parts places there. The row records each move as
`question_set` (`from`, `to`) and `waypoint_config[]` (`id`, `from`, `to`).
`config[]` is not part of any answer binding, so no signature goes stale. When
`AGENTS.md` exists on disk, the upgrade also rewrites `AGENTS.md` and
`AGENT-REFERENCE.md` to the installed Create release's generated copies (`CLAUDE.md`
is left alone) and prints each rewritten file with the commit holding its prior
bytes (plus whether it had local edits against the previously installed Create).
With all four pins already current, the writer still runs when `question_set`,
any waypoint `config[]` or the generated guide is stale. In a collection member
directory (`members/<name>`), `packages upgrade <member-dir> --by <operator>`
performs a guide-only refresh through the collection-owned install, rewriting
and committing the member's `AGENTS.md` and `AGENT-REFERENCE.md` without a
manifest or `package_upgrades[]` row. It refuses `PACKAGE_UPGRADE_CURRENT` only
when nothing is left to move. A question set that
names no parts version is left alone; its warning remains.

The same project check runs in fresh processes before and after the install
swap, avoiding cached parts modules. Added or changed refusals abort the move;
the record, manifest, lockfile and original install are restored. Passing
`--rehearsal` runs the staged install and fresh-process check in scratch without
touching the project directory, `node_modules` or Git history, printing (or with
`--json` emitting) what the upgrade would change; stored `rehearsal: true` rows
from earlier releases remain valid and clear when a live `packages upgrade --by
<operator>` runs. Complete a live upgrade before another process reads or writes
the project. This is an operator pin migration, not a review verdict or stage
transition.

## Composed idle direction (direction@3, create#600 and #601)

The composed route carries the layers and character motion inside one model.
The view is fixed at that model's stage. It has no camera keys, timing keys,
clip selector or Create scene record. `scene write` is not part of this route.
Existing direction@1 and @2 documents and publications retain their contracts.
No new SINCE applies: these rules apply only to direction@3.

Stored `post_composition.value.compose` and `post_timing.value` can bind
historical choices or resolved delegations. The timing value has `seconds`
and `loop: true`. The closed
`value.compose` shape `{canvas,plates,order,character,idle_tracks}` supplies
`canvas:{width,height}`, named `plates:{name,image,at,opaque_backdrop?}[]`,
`order`, `character:{offset,scale?}` and `idle_tracks:{bone,property,keys}[]` in
Parts' and `rigc`'s own vocabulary: vector bone properties (`translate`, `scale`,
`shear`) take two-number key values `v: [x, y]`, and scalar bone properties
(`translatex`, `translatey`, `scalex`, `scaley`, `shearx`, `sheary`, `rotate`)
take one-number key values `v: [n]`, with key times starting at `0`, strictly
increasing, and ending at one common positive `end` across all tracks. Use
`idle_tracks: []` when the scene adds no motion to the rig idle. The scene still
declares `animations.idle` with `tracks: []` and `duration` equal to the cited
timing seconds. Copy the composition into `spine-parts-scene/1` and run Parts
compose. Create reads its producer reports and never repeats dial-range,
loop-closure or canvas-containment measurements. A smaller canvas than the
accepted character's stage is allowed.

```sh
rig-create direction check 5 <dir> --json
rig-create job open <dir> --rig 5 --reviewer owner --role owner
```

Numbered composed `direction write <N>` is retired (`NUMBERED_WRITER_REMOVED`,
exit 2); on the current path, run `scene write --compose-scene <file>`,
`direction write --file <intent.json>`, and
`record direction --from <dir> --direction specs/direction/direction.json`.
In stored numbered posts, the closed `rig-create/direction@3` document contains
exactly these fields:

| Field | Contents |
| --- | --- |
| `schema` | `rig-create/direction@3` |
| `rig` | `{version,acceptance}`; the writer fills the same rig-review signoff, verdict reference and review-package seal used by scene@1. Authored input may omit `acceptance`; supplied acceptance is replaced from the record. |
| `compose` | `{scene:{path,sha256},out,report:{path,sha256},check:{path,sha256},run:{path,sha256},clipped_bounds?:[x0,y0,x1,y1]}`; `clipped_bounds` is carried by the writer from `compose-run.json` `characters[0].placement.clipped_bounds` when the scene character opts into `canvas_clip: true` |
| `model` | `{path,sha256}` of `outputs/v<N>/compose/check/build/skeleton.model.json` |
| `take` | `{duration,loop}`. Duration equals the scene idle duration, the single compiled idle duration, cited timing seconds and the common track end when tracks are present. Both loop flags must be true. |
| `citations` | `{camera,timing,composition}`; exact guide/ask citations for camera_depth, post_timing and post_composition, each with quote or delegated:true |

The camera quote carries the recorded answer as it is. No camera value is
parsed and no "fixed" answer is required. The compiled idle has no loop field;
Create does not read one, nor `scene.animations.idle.loop`. Compose's green
check proves closure. The take always repeats.

As with other direction documents, input paths and hashes declare closed file
bindings. Stored @3 posts carry their final paths and actual raw-byte hashes:
`compose.out` is `outputs/v<N>/compose`; `report`, `check` and `run` are that
root's `scene.json`, `check/check.json` and `compose-run.json` respectively.
Every compose file is inventoried byte-for-byte in the post's `outputs[]`, and
the scene's exact bytes are retained at `evidence/compose-src/v<N>/scene.json`,
also inventoried. Scene plate image strings remain the exact
registered project-relative paths from the cited owner value.

The source scene, report and model must agree with the cited canvas and
placement. Each plate's bytes must pass `plateRegistration`, including input
writer metadata or a complete prepared-input/plate receipt chain. Composition
must come from the recorded `post_composition` choice or historical decided delegation. For cited
offset `[ox,oy]`, scale `s` (default `1`) and canvas `Cw×Ch`, Create uses Parts'
reported `rig_size` (`W×H`) to check the reported shift in Spine axes against
`[ox + (s·W − Cw)/2, Ch − oy − s·H]`. If the rest of the scene identifies a
single cited composition, a scene offset that causes a different reported
shift also gets `DIRECTION_COMPOSE_PLACEMENT`. Create reads Parts' bounds and
clipping from the sealed report and compose-run placement. The composed model
stage must match the cited canvas as `{x:-Cw/2,y:0,width:Cw,height:Ch}`. The
producer check must report `PASS: true` and `gate_spine_html_green: true`.

`compose-run.json` is bound by bytes and must have Parts' closed
`rig-compose-run/1` shape: `{spec,scene:{path,sha256},characters:[{id,build,
files:[{path,sha256}]}],plate:{path,sha256}|null,plates:[{name,path,sha256}]}`.
Its scene hash must equal the retained scene's raw-byte hash, including
whitespace. Character ids and build strings must match the scene. Create
compares the consumed `parts.json`, `rig/rig.json`, `rig/motion.json` and
`rig/images/*` files against the accepted rig's `versions[].outputs`, relative
to `versions[].review_package.from`. The three mandatory files must agree in
both directions. Parts consumes only distinct images named by the default
skin, including generator depth images: every consumed image must exist with
the same hash in the frozen outputs and acceptance-sealed package's `out/`
files, while unused accepted images may be absent from the run. The frozen
and sealed file sets and hashes must still agree with each other, including
unused images, and frozen bytes must match those hashes. A missing root,
mandatory file or consumed image, or a changed hash refuses. The consumed
`check/check.json` binding is required in the run record but is not compared to
the rig record, which need not retain that report. The original scene and
character build paths are provenance strings; they are not reopened or
required to equal the frozen paths when the hashes agree.

All consumed named plate bindings must exactly match the registered scene
plates by name, path and raw-byte hash, without missing or extra entries. A
nonnull legacy `plate` binding must also match registered plate bytes; it is
never ignored. New @3 scenes still use the cited named-plate vocabulary.
The character comparison takes a list of bindings; @3 currently authorizes
exactly one accepted rig, not a second registered character.

A refused write leaves `project.json` byte-identical and removes its newly
staged compose and scene copies. Existing immutable destinations refuse.
The camera/timing patch command remains for @1/@2; a changed composed take uses
a new `direction write` with newly produced compose output.

For @3, `job open --rig <N>` publishes the compiled build under
`outputs/v<N>/compose/check/build/` at its original paths: the model at
`model.path`, its atlas and its pages, plus the direction document and manifest.
The rest of the frozen compose inventory (`scene.json`, `check/check.json`,
`compose-run.json` and any other check reports) stays in the record and is not
published. Each published build file must match its recorded hash, and a
declared build path that Review's `jobPath` rule refuses is
`JOB_PUBLICATION_INVALID` before anything is written. It does not substitute
the accepted character package. The release-pinned Review 5.6.0 reads
direction@3.
