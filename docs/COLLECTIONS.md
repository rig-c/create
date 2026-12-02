# Collections

Several rigs that belong together — characters cut from one group painting,
wearing one outfit set, sharing a pose, composed into one lineup — are a
**collection**. Shared direction is given once and inherited; a member answers
only what differs; one reference member goes first and sets the direction for
the rest; composition belongs to the collection; and a collection version pins
the exact member builds it was made from. The empty skeleton is
[../templates/collection.json](../templates/collection.json) with
[../templates/shared/conventions.json](../templates/shared/conventions.json);
the schema is `rig-create/collection@0`, v0 like a project's
([PROJECT.md](PROJECT.md)).

## Layout

```
<collection>/
  collection.json      shared interview, member order, cross bars, composition, pins
  AGENTS.md            the collection's agent guide; CLAUDE.md imports it
  package.json         the rig-c packages, pinned once for every member
  shared/
    conventions.json   conventions every member follows
  members/<name>/      an ordinary project (the layout in PROJECT.md), without package.json or .git
  inputs/              the group painting, shared references
    references/
  evidence/v<N>/       what a collection output or review rested on
  derived/             regenerable (ignored by git)
  outputs/v<N>/        lineup, outfit-switch takes (ignored by git)
  scratch/             (ignored by git)
```

### Making one

```
rig-create init --collection <dir> [--no-install]
rig-create init --member <collection dir> <name> [--owner-language <tag>]
rig-create owner-language set <tag> [<member dir>]
```

`init --collection` writes the layout above: `collection.json` and
`shared/conventions.json` from the templates, both named after the folder, a
`.gitignore` for the untracked folders, the `package.json` pins, the install
(unless skipped with `--no-install`; an install failure refuses
`INIT_INSTALL_FAILED` after the initial commit), `AGENTS.md` and `CLAUDE.md`,
and a first commit of exactly those files (`INIT_GIT_FAILED` if Git fails).
**The collection is one git repository.** A collection version pins committed
member records, so the collection's history has to hold the member files it
pins; a member with a repository of its own would be an opaque gitlink and fail
pin verification (`PIN_MEMBER_COMMIT_UNVERIFIED`).

`init --member` takes the collection folder and a **name**, not a path: it
derives `members/<name>/`, so a member cannot be made outside `members/`, and a
folder that is not a collection is refused (`INIT_NOT_A_COLLECTION`) before
anything is written. Pass `--owner-language <tag>` (for example `ko` or `en-US`)
to declare `project.json.owner.language` at creation, or set it later in the
member with `rig-create owner-language set <tag> [<member dir>]`
([PROJECT.md § Owner language](PROJECT.md#owner-language)). Passing
`--owner-language` to `init --collection` or repeating it is refused with
`OWNER_LANGUAGE_USAGE`: owner language is declared per member project.

`init --member` writes an ordinary project in `members/<name>/` (`project.json`,
`.gitignore`, `inputs/references/`, `evidence/`, the ignored folders, and
`AGENTS.md`/`CLAUDE.md` with package doc links pointing at `../../node_modules/`),
registers it in `collection.json` `members[]`
(`{ name, project: "members/<name>/project.json", input: null, note: null }`),
and commits exactly those files and `collection.json` in the collection's
repository. A member has **no `package.json` and no repository of its own**: the
collection pins the packages once, so every member is built with the same
versions and a cross bar measures one toolchain; `rig-create interview --check`
in a member reads the collection's install.

Every framing answer, waypoint guide and post item guide the collection gave
starts in the member as an `inherited` reference (below), written with
`"by": "rig-create"`. Where the collection's answer is `null`, `"per-member"`
or a `deferred` entry, the member's starts `null`: the member's own question.
Refused by name before writing: a duplicate (`INIT_MEMBER_EXISTS`, in
`members[]` or as a folder), a name that is not one folder name
(`INIT_MEMBER_NAME_INVALID`), a collection with no `name`
(`INIT_COLLECTION_UNNAMED`), and a `collection.json` with uncommitted changes
(`INIT_COLLECTION_DIRTY`), so the member's commit never carries someone else's
edit. Outside a git work tree the files are written and nothing is committed.

### Members live inside the collection

`members/<name>/project.json`, not top-level projects referenced by name. A
member's input is cut from the collection's painting and its interview inherits
the collection's answers, so it has exactly one parent; a top-level project that
two collections referenced would inherit two answers to the same question. A
character wanted somewhere else is a new project, which may point at this one.
The folder path is the membership record, so `project.json` needs no
back-pointer and keeps its shape.

## What the collection owns

| Field | Holds |
| --- | --- |
| `interview.questions[]` | Questions with `scope: "collection"`, answered here only (`id`, `scope`, `text`, `source`, `answer`, `history[]`): `members`, `reference_member`, `style`, `outfits`, `composition`. Same answer shape as [INTERVIEW.md](INTERVIEW.md#answer-shape). |
| `interview.framing[]`, `interview.waypoints[]`, `interview.post` | The INTERVIEW.md guides, given **once** for every member. An answer whose `value` is `"per-member"` leaves that guide to each member. |
| `plan.order[]` | One entry per phase (`phase`, `members[]`, `runs`: `alone` or `parallel`, `rests_on[]`, `ends_with`). Phase 1: the **reference member** goes alone through its rig build so its `current.rig` sets the direction for the rest. Phase 2: the remaining members build in parallel; hold owner conversations one member at a time so choices do not contradict each other. |
| `plan.cross_bars[]` | Bars measured across members, e.g. *the shared pose plays on every member in every outfit*. Each names the answers it rests on (`rests_on`), which members and variants it covers, and the `receipt` that measured it. |
| `plan.steps[]` | Composition steps — post-production at collection level — same shape as a project's post steps ([PROJECT.md § The plan](PROJECT.md#the-plan)). |
| `members[]` | `name`, `project` (path to its `project.json`), `input` (where its painting comes from: its own file, or a crop of the shared one), `note`. |
| `shared` | Path to `shared/conventions.json`: the variant (outfit) set, shared motion, shared pose, bone naming — what every member follows. It points at files by path rather than copying them. |
| `composition` | `lineup`, `layers[]` (who overlaps whom), `outputs_wanted[]`. **Composition belongs to the collection, never to a member**: a member's project does not hold a lineup or a group take, so a lineup cannot drift between two members' records. |
| `inputs[]`, `derived[]`, `archive`, `notes[]` | As in a project. |
| `versions[]` | Collection versions, each with `pins` (below), `composition_inputs`, `outputs`, `evidence`, `verdicts`, `changed`, `answers_feedback`. |
| `signoffs[]`, `stage`, `stage_values` | Stage marker and optional recorded human sign-offs (below). |

### Deferring a collection question

Only `interview.questions[]` entries with `scope: "collection"` may be
explicitly deferred:

```
rig-create collection answer composition <dir> --by <who> --defer-until motion --reason-file <file>
rig-create collection answer composition <dir> --by <who> --value-file <file>
```

File paths are relative to the collection folder, or absolute. Invalid flag
combinations refuse `COLLECTION_USAGE` (exit 2). The reason file supplies
nonblank text unchanged. `--defer-until` records
`{ "deferred": { "by": "…", "at": "…", "reason": "…", "until_stage": "motion" } }`
as the question's `answer`, with `at` set from the clock. `until_stage` must
be an ordered collection lifecycle stage strictly later than the effective
current stage. `paused` is excluded as a deadline. A paused collection uses
its effective stage, as the collection check does. The writer stores the
canonical stage even when given a legacy name. Checks use the historical order
for a legacy cursor and legacy deadline together, and compare mixed names at
the canonical step boundary.

Before the deadline the check emits `COLLECTION_ANSWER_DEFERRED`, preserving
its exit status. At the deadline it refuses `INTERVIEW_INCOMPLETE`, and past
it `COLLECTION_ITEM_SILENT`. Resolve the deferral with `--value-file <file>`.
That file contains an ordinary answer object in the
[interview answer shape](INTERVIEW.md#answer-shape), including `verbatim`
and `value` for a user answer. The writer sets its `by` and `at`. Both forms
validate the candidate with the collection record check before writing;
unrelated pre-existing refusals may remain. Refused writes leave `collection.json`
unchanged, and successful writes update `collection.json` in place without
committing. The previous non-null answer moves into the question's `history[]`
when that array exists, including when an ordinary answer replaces a
deferral. Without a history array it is simply replaced. All bytes outside
the answer and history values remain unchanged.

A deferral supplies no inherited value. New members start with a `null` answer
where a shared answer is deferred, and an existing inherited reference to a
deferred answer resolves as silence. Member-local deferrals and deferrals on
framing, waypoint or post guides refuse `ANSWER_MALFORMED`. Their stage
boundaries remain the way post items wait for `motion` (`post-interview` in
stored legacy records).

### `shared/conventions.json`

| Field | Holds |
| --- | --- |
| `schema` | `rig-create/conventions@0` |
| `collection` | the collection's `name` |
| `variants` | `values[]` (outfit or other variant names), `source` (the answer they come from), `what_changes`, `what_stays` |
| `shared_motion` | `source` (which member's or file's motion every member plays), `note` |
| `shared_pose` | `what` (the pose every member shares), `receipts[]` (the measurements that showed it plays on each) |
| `bone_naming` | `declared` (the naming rule), `observed` (what the builds actually use, if it differs) |
| `notes[]` | free text |

## Inherited, overridden, own

A member answers the same questions as any project, and every one of its
answers carries a `basis`:

| `basis` | Meaning | Shape |
| --- | --- | --- |
| `inherited` | The collection's answer applies unchanged. The value is **not copied**: it is read from the collection, so a later change to the collection answer reaches the member. | `{ "basis": "inherited", "from": { "collection": "<name>", "question": "<id>" }, "by": "rig-create", "at": "…" }` |
| `overridden` | The collection answered, and this member differs. A user answer (or a delegation) plus what it overrides and the user's reason. | the user-answer or delegated shape, plus `"basis": "overridden"`, `"overrides": { "collection", "question", "collection_answer_at" }`, `"why_verbatim"` |
| `own` | The collection did not answer it, deferred it, or answered `"per-member"`. An ordinary answer. | the user-answer, delegated or not-applicable shape, plus `"basis": "own"` |

An inherited answer is a reference, not a copy:

```json
{ "basis": "inherited", "from": { "collection": "harbour", "question": "motion" },
  "by": "rig-create", "at": "2026-11-12T10:00:00Z" }
```

An override keeps what it overrides and why, so a later reader sees why one
member differs:

```json
{ "basis": "overridden",
  "overrides": { "collection": "harbour", "question": "constraints", "collection_answer_at": "2026-11-11T15:00:00Z" },
  "delegated": false, "by": "owner", "at": "2026-11-12T10:04:00Z",
  "verbatim": "Put physics on her skirt.",
  "why_verbatim": "Hers is long; the others are short.",
  "value": [{ "part": "bottomwear", "effect": "physics" }] }
```

An inherited answer is resolved before use: if the collection's answer is
delegated, the member inherits the delegation and the agent's decision with it,
and a bounce on it is attributed to the collection's answer as delegated. An
override is the record of why one member differs; it is never written to make a
member match what the agent already built.

### Recording a member override

```
rig-create interview-options <question> [<member dir>] --file <path>
rig-create interview-answer <question> [<member dir>] --set <path> --sha256 <hash>
  --pick <ask>=<option> --by <owner> --owner-chat <words file> --said-at <ISO>
  --relayed-by <operator> --why-file <file>
```

`interview-answer` replaces an inherited answer locally. If `classify()`
resolves the shared answer as silent (withdrawn to `null`, deferred, or a user
answer of `"per-member"`), it records `basis: "own"` with no `overrides` and
refuses `--why-file` (`INTERVIEW_OPTIONS_USAGE`). A shared delegation remains
shared, as classified, even when its agent decision says `"per-member"`.

When a shared answer still applies, the writer records `basis: "overridden"`
and requires `--why-file <file>` alongside the shown option set and relayed
owner chat. The file must contain nonblank UTF-8. Its exact text, including
spaces and newlines, becomes `why_verbatim`; a note, an option label or agent
reasoning is not a substitute. A fresh replacement of an overridden answer
requires a fresh reason file too. Missing, blank or unreadable reasons refuse
`OVERRIDE_REASON_MISSING` before writing, leaving `project.json` byte-identical.

The writer fills `overrides` from the inherited collection reference and the
resolved answer's `at`. When replacing an override it preserves that original
reference. A legacy overridden answer without `overrides` recovers its
reference from the most recent inherited record in the item's `history[]`,
using the same collection-answer lookup as a fresh override. It retains
earlier local answers in history and never changes the parent collection.

The member check validates overrides in current answers and `history[]`:
`overrides.collection` names the parent collection (`OVERRIDE_COLLECTION_INVALID`),
`overrides.question` names an answered collection question (`OVERRIDE_QUESTION_INVALID`),
`collection_answer_at` matches a current or historical answer's `at`
(`OVERRIDE_ANSWER_STALE`), and `why_verbatim` is nonblank
(`OVERRIDE_REASON_MISSING`). A later collection answer does not invalidate a
reference whose source remains in history. These checks also run before an
override write. `OVERRIDDEN_ANSWERS_SINCE = 2026-11-06T00:00:00Z` dates the
contract by the member answer's own `at`: earlier invalid records WARN; records
on or after that date, or without a readable date, refuse. Codes are in
[CHECKS.md](CHECKS.md#refusals).

### Sealing inherited answers with `collection-binding`

```
rig-create collection-binding [<member dir>] [--out <path>]
```

Because a member's inherited answers point at `../../collection.json` outside
the member directory, member-scoped operations that seal a self-contained
project closure — such as publishing a member in Review or checking an isolated
retained copy — require a bound snapshot inside the member project. Without a
valid binding, publication refuses `JOB_RECORD_COLLECTION_EXTERNAL`.

`collection-binding` reads `../../collection.json` and the member's
`project.json`, writes a `rig-create/collection-binding@1` snapshot to
`evidence/collection-binding.json` by default (or to `--out <path>`, which must
be a literal member-relative `.json` file outside ignored folders such as
`derived/`, `outputs/` and `scratch/`, never `project.json` or `package.json`,
and traversing no symlinks), sets `project.json.collection_binding` to
`{ path, sha256, spec: "rig-create/collection-binding@1", collection_sha256 }`,
and commits both files in the collection repository. If the bound pointer and
snapshot bytes already match, nothing is rewritten.

In a live member folder (`<collection>/members/<name>/`), every check compares
`collection_binding` against the live `../../collection.json` byte hash,
interview snapshot and resolved `inherited_answers`; outside a live member
folder, verified retained copies read the bound snapshot directly. After
`../../collection.json` changes, rerun `rig-create collection-binding` in each
affected member before publishing from that member. Invalid invocations or
mismatched records refuse without mutating the member tree:
`COLLECTION_BINDING_USAGE`, `COLLECTION_BINDING_PATH_INVALID`,
`COLLECTION_BINDING_NOT_A_MEMBER`, `COLLECTION_BINDING_MEMBER_MISMATCH`, and
`COLLECTION_BINDING_INHERITED_INVALID`.

## Collection stages

`parts` → `reference` → `members` → `motion` → `direction` → `accepted`,
plus `paused`. The check also reads the historical order `interview` →
`plan-approved` → `reference` → `members` → `post-interview` → `post` →
`direction-review` → `accepted`, plus `paused`. Reports show `interview` and
`plan-approved` as `parts`, `post-interview` and `post` as `motion`, and
`direction-review` as `direction`.

On the current path, no stage waits on a recorded approval gate: neither
`collection --check`, `collection pin` nor `next` requires `signoffs[]` entries
on passed stages. Tell the owner each stage's plan in chat and move on; any
stored `signoffs[]` entries are checked for human authorship (`SIGNOFF_NOT_HUMAN`)
and known collection stage names (`SIGNOFF_UNKNOWN_STAGE`). A current-path
collection at `"paused"` is admitted unsigned with a `pauses[]` entry dated from
`CURRENT_PAUSE_SINCE` (`signoff: null`), while a stored signed pause validates
its human `{ "stage": "paused" }` sign-off (`PAUSED_UNSIGNED`, `PAUSE_MALFORMED`).
A paused collection with canonical `stage_values` uses the latest pause's
origin, or `parts` when there is no usable origin. The historical effective
stage is the first signoff-capable stage without a stage-level signature
(or `accepted`).

| Stage | Scope | What happens |
| --- | --- | --- |
| `parts` | Collection | Answer the collection questions (`members`, `reference_member`, `style`, `outfits`, `composition`, or defer a collection question) and the shared framing and waypoint guides (or `"per-member"`). Set the member phase order (`plan.order[]`) and cross-member bars (`plan.cross_bars[]`). |
| `reference` | Reference member | Take the reference member through its own four-step project workflow to record and inspect its `current.rig` as the shared baseline. |
| `members` | Remaining members | Build and check the remaining members' rigs against the inherited direction and cross bars. |
| `motion` | Collection | Record the shared post guides (`camera_depth`, `post_timing`, `post_composition`, or `"per-member"`) and composition steps (`plan.steps[]`). Compose the lineup, layers and collection outputs under `outputs/v<N>/`, then freeze each collection build with `rig-create collection pin`. |
| `direction` | Collection | Inspect the pinned collection output with the owner and address any member or composition feedback. |
| `accepted` | Collection | Completed collection output. |
| `paused` | Collection | Work stopped with a current-path `pauses[]` entry (from `CURRENT_PAUSE_SINCE`) or a human `{ "stage": "paused" }` sign-off in `collection.json`. |

Run `rig-create next [<dir>] [--json]` on a collection folder to inspect its
current stage, any collection-record refusals and remedies, each member's
`rig-create next <member dir>` command, and — when any member uses `current`
outputs — the `rig-create collection pin <dir>` move.

## Pins: a member change never silently changes a collection output

A collection version pins the exact member builds its outputs were made from.
For a member on the current path (`project.json` carries `current`), `collection pin`
writes a `kind: "current-rig"` pin binding the member's literal registered
`project.json` path, the SHA-256 of its committed bytes, the full collection
Git commit OID holding those bytes, and `current.rig.files_sha256`:

```json
"pins": [
  {
    "member": "keeper",
    "kind": "current-rig",
    "record": {
      "path": "members/keeper/project.json",
      "sha256": "…",
      "commit": "…"
    },
    "rig": {
      "files_sha256": "…"
    }
  }
]
```

The `current-rig` pin binds the committed member record and its verified rig
file inventory (`current.rig.files_sha256`); proving which inputs composed a
collection output requires a separate receipt.

For historical numbered members (`versions[]` without `current`), a pin records
the member's rig `version` (or `null` for work predating `versions[]`) and the
per-variant `rigs[]` file list (`model`, `atlas` `.atlas` and page images, and
`provenance.config`, relative to the member folder):

```json
"pins": [
  { "member": "keeper", "version": 2, "rigs": [
      { "variant": "default", "files": [
          { "role": "model", "path": "outputs/v2/skeleton.json", "sha256": "…" },
          { "role": "atlas", "path": "outputs/v2/atlas.atlas", "sha256": "…" },
          { "role": "atlas", "path": "outputs/v2/atlas.png", "sha256": "…" },
          { "role": "config", "path": "derived/v2/config.json", "sha256": "…" } ] } ] }
]
```

### Recording a collection version

```
rig-create record rig [<member dir>] --from <dir> --config <file>
rig-create collection pin [<dir>] [--changed <sentence>]
rig-create collection pin [<dir>] [--changed <sentence>] [--member <name>=<version>]...
```

Build and record each current member's rig (`rig-create record rig`, committed
in the collection repository), write the collection output into `outputs/v<N>/`
(`N` the next collection version), then run `rig-create collection pin [<dir>]`.
It appends `versions[]` entry `N` to `collection.json` with `at`, `pins`, the
`sha256` and byte size of every file under `outputs/v<N>/`, `changed`, and
empty `composition_inputs`, `evidence`, `verdicts` and `answers_feedback`. It
writes `collection.json` without committing it.

Current-data members always pin their committed `current.rig`: passing
`--member <name>=<version>` for a current-data member is refused before writing
with `PIN_SELECTION_INVALID` (omit `--member` for current members). The
repeatable `--member <name>=<version>` flag is only for historical numbered
members, where it locks a positive integer rig version `n` with
`"selection": "explicit"` instead of the member's latest numbered rig version;
`bun scripts/generate-collection-pin-fixture.ts <fresh dir> --check` reproduces
the numbered selection fixture.

`collection pin` refuses before writing when:
- `members[]` is empty (`PIN_NO_MEMBERS`), an entry lacks a string `name`
  (`MEMBER_MALFORMED`), or a member's `project.json` is missing or invalid
  (`MEMBER_PROJECT_MISSING`);
- a current-data member has duplicate registrations in `members[]`
  (`PIN_MALFORMED`) or is given `--member <name>=<version>`
  (`PIN_SELECTION_INVALID`);
- a current-data member lacks a valid `current.rig`, or a numbered member lacks
  a rig version, model/atlas output or file hash (`PIN_NO_BUILD`);
- a current-data member's registered path is not the literal regular
  `members/<name>/project.json` inside the collection Git work tree, `HEAD`
  cannot be resolved, or the working `project.json` bytes are uncommitted or
  differ from `HEAD` (`PIN_MEMBER_COMMIT_UNVERIFIED` — commit the member's rig
  record first, then pin);
- a numbered member's rig file on disk drifted from its recorded version, or
  `collection.json`, a pinned member record or `outputs/v<N>/` changed while
  pinning, or another `collection pin` lock is active (`PIN_SOURCE_DRIFT`).

### The pin check

```
rig-create collection --check [<dir>] [--json]
rig-create interview --check [<dir>] [--json]
```

Pointing `interview --check` at a collection directory or `collection.json`
runs the same check as `collection --check`. The pins checked are those of the
**latest collection version that has outputs** (`pins_checked` in `--json`) —
the one a person would be shown; a version pinned before its `outputs/v<N>/`
files exist is not checked yet. Every member in `members[]` is compared with
its pin:

| Pin mode | What is verified | When the member changes later |
| --- | --- | --- |
| Current rig, `"kind": "current-rig"` | `record.commit` resolves in the collection Git repository to a regular tracked blob at the literal `members/<name>/project.json` path matching `record.sha256`, with a valid `current.rig` matching `rig.files_sha256` | Refuses `PIN_MEMBER_COMMIT_UNVERIFIED` if the commit, blob, record digest or rig digest fails; warns `PIN_MEMBER_EARLIER` when the committed pin verifies and the member has a different live `current.rig.files_sha256` or no live rig to compare |
| Numbered default, no `selection` | Latest numbered rig version, which must match the pinned `version` and file hashes | Refuses `PIN_STALE`; make and pin a new collection output |
| Numbered explicit, `"selection": "explicit"` | Recorded rig version `n` and its variant and file hashes | Newer member versions leave the lock valid; refuses `PIN_STALE` if version `n` disappears or its file list, variants or hashes differ |
| Legacy, `"version": null`, no `selection` | Pinned file hashes on disk while the member has no rig `versions[]` | Refuses `PIN_STALE` when a rig version appears or a pinned file on disk drifts |

Pin findings name the affected member or pin entry:
- `PIN_MEMBER_COMMIT_UNVERIFIED`: a `current-rig` pin cannot be resolved in the
  collection Git repository to a regular tracked blob at the literal registered
  `members/<name>/project.json` path (symlinks and gitlinks are refused), or
  the committed blob fails schema, `record.sha256` or `current.rig.files_sha256`
  verification.
- `PIN_MEMBER_EARLIER` (warning, exit 0): the committed `current-rig` pin
  verifies, and the working member now has a different live
  `current.rig.files_sha256` or no live rig to compare (for example
  `current.rig` is absent or the live member path is unreadable). Keep the
  pinned output as a historical snapshot, or build a new collection output and
  run `collection pin` for the live rig.
- `PIN_MALFORMED`: a `current-rig` pin lacks a full commit ID or 64-hex SHA-256
  fields, the checked version carries duplicate pins for a `current-rig`
  member, or a numbered pin lacks `{ member, version, rigs[] }` with readable
  file entries.
- `PIN_SELECTION_INVALID`: a persisted pin carries invalid `selection`
  metadata.
- `PIN_STALE`, `PIN_MISSING`, `PIN_UNKNOWN_MEMBER`: a numbered or legacy pin no
  longer matches its member build, a registered member has no pin in the
  checked version, or a pin names an unregistered member.
- `OUTPUT_CHANGED` and `MEMBER_UNREGISTERED` (warnings, exit 0): a pinned
  file under `outputs/v<N>/` drifted on disk, or a folder under `members/` is
  not listed in `members[]`.

The check also validates the collection record: `schema` (`SCHEMA_UNKNOWN`),
`stage` (`STAGE_UNKNOWN`; a stale `stage_values` list warns
`STAGE_VALUES_STALE`), scratch-path bindings, any recorded `signoffs[]` and `pauses[]` entries
(`SIGNOFF_NOT_HUMAN`, `SIGNOFF_UNKNOWN_STAGE`, `PAUSE_MALFORMED`, and
`PAUSED_UNSIGNED` when `stage` is `"paused"` without a current pause entry or
human `paused` sign-off), the collection's own questions, shared framing answers
and shared waypoint guides (`INTERVIEW_INCOMPLETE` at `parts` or legacy
`interview`, `COLLECTION_ITEM_SILENT` after that boundary, and
`COLLECTION_ANSWER_DEFERRED` before a deferral deadline). The same answer
checks apply to `post.items` from `motion` or legacy `post-interview`. The
check also verifies that every `members[]` entry has a readable `project.json`.
It does not check `plan.order`, `cross_bars` or `composition`, and it does not run each member's
project check: run `rig-create interview --check` and `rig-create next` in each
member. Codes: [CHECKS.md § Collections](CHECKS.md#collections).
