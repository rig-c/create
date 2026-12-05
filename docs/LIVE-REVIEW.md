# Writer-owned live review

## The live Review loop

Use Review to inspect the current parts, rig or direction and leave comments.
Tell the owner the step plan and ask the composition question in
chat. Relay their exact words through Create when recording an answer or
an optional signoff. Work proceeds through the checks and writers.

1. Start a host with the recorded result you want to show. Use the owner's
   declared language and the Review bootstrap identity. Leave the first
   process running. Share its private URL after `job open` reports the
   current result as `published` or `already published` with a publication ID.
2. Open with the desired current selector again to show the next recorded
   result. A reused open publishes and exits while the first host stays up
   and the page updates in place.
3. List or wait for finalized comment acts. Ingest each comment-only
   `act@10` through `comment --from-review <actId>`. It retains the
   comment and the files seen by content hash. Use `comment --close` to
   record the changed files and their hashes or explain why the output
   was kept as is. `next` shows both commands for an open comment on a
   recorded output. After a rebuild, it can show the comment as `[earlier]`
   and still list it in `awaits` until you close it.
4. If the host stops, restart it with the same project, reviewer and role,
   then reconcile before further bound writes. Close when finished. See
   [Job retirement](JOB-RETIREMENT.md) for recovery across pin changes.

## Job commands

```sh
rig-create job open [<dir>] --reviewer <id> --role owner|delegate --current <parts|rig|direction>
rig-create job acts [<dir>] [--json [--omit-images]] [--wait [--timeout-ms <ms>]]
rig-create comment --from-review <actId> [<dir>]
rig-create comment --close <index> [<dir>] --act-sha256 <hash> --after <path>=<hash>
rig-create comment --close <index> [<dir>] --act-sha256 <hash> --no-change --reason <text>
rig-create job reconcile [<dir>]
rig-create job withdraw-act <actId> [<dir>] --by <owner> --owner-chat <file> --said-at <ISO> --relayed-by <operator>
rig-create job close [<dir>] [--retire-refused]
rig-create job close [<dir>] --discard-acts <reason> --by agent
rig-create job close [<dir>] --discard-acts --by <owner> --owner-chat <file> --said-at <ISO> --relayed-by <operator>
```

For a comment act with any pinned comment, mesh edit, landmark edit or
explicit correction, relay the owner’s exact reply to keep the output as is. Add
`--answers-comment <hash> --by <owner> --owner-chat <file> --said-at <ISO> --relayed-by <operator>`.
The reply must follow the comment and name its retained act hash. For a
remark without an anchor, edit or correction, the reply is optional. Using
`--no-change` without a reply records the agent and the reason for keeping
the output. Earlier closures of plain remarks with that same record shape
also stand without an owner-reply warning.
New acceptances with closed comments carry `comment_dispositions`, listing
each comment, its retained act SHA-256, the closure index and its disposition.
The acceptance summary and text handoff show the original words and the
agent’s reason for agent-closed remarks.

The current selector publishes `review-live.json` with `subjects: []`.
A missing or invalid recorded output refuses before publishing. `record`
writes the local output inventory. `job open --current` publishes it.
The live result is the Review head confirmed by the publication ID in the
successful command output. A local `review-live.json` revision describes the
prepared result. `JOB_PUBLISH_PENDING` means acknowledgment is still due.
Waiting for a new act can return `JOB_NEXT_TIMEOUT` (exit 3). The JSON listing
still shows the words and comments of historical acts whose ingestion
writers have retired. See the [act codes](CHECKS.md#finalized-review-acts).

By default, `job acts --json` includes inline comment crop PNGs. `next` suggests
`job acts --json --omit-images` for a smaller listing. It marks each omitted
PNG with `png_omitted: true` and keeps the existing crop metadata, including any
Review job-relative `path` and `sha256`. `--include-images` is a compatibility no-op.

The versioned `review_job` stores the job ID and origin. The host installs
its fetch grant in the private `.rig-create-review-binding.json` and checks
effective ignores for that file and the durable `.rig-create-review/`
outbox. Keep these private and let Create write them. Closing revokes the
grant. Listener shutdown alone preserves the active job.

Re-opening with an existing binding keeps its job. A running host is reused.
A stopped host restarts on the same job, state directory and port, and the
draft is published again only when the head publication no longer matches the
current record bytes. A binding whose root is another directory was copied
with the project (a clone or a move). `job open` never reads that binding's
host state or connects to its port: it opens this root's own job in its own
state directory, replaces the copied binding and rewrites `review_job`. Before
that, `job close` with the copied binding refuses `JOB_HOST_REUSE_MISMATCH` on
`root` before any attach, and a copied outbox entry refuses
`JOB_OUTBOX_INVALID`.

The outbox, intents and discard log live in the project-root
`.rig-create-review/`, independently of the binding and TMPDIR. Its directories
are owner-only 0700 and files 0600, with symlinks refused. Private Review host
state stays outside the project under the system temporary directory, as its
host contract requires. Losing that host state leaves the durable publication
HOLE visible.

## Compatibility selectors

For already recorded work, `job open --draft <id>` shows a retained draft;
`job open --rig <n>` selects a retained numbered rig or post (`1` or `v1`).
`job open --questions` and `--question <id>` show pending question sets.
Share step plans in chat. The `job open --plan` selector was retired in 3.0.0.
The record publication reader still validates the identities and files in stored
plan publications. The live selectors are view-only. Choose one selector per open.
A legacy package-only host must be closed before opening a job that needs
record publications. Review comments can also be displayed or kept with
historical evidence. The current workflow uses the current selector above.

## Phase 1 results

This section describes the historical numbered publication formats and the retained reader. Use the current selector for new work.

Numbered package writers are retired (`NUMBERED_WRITER_REMOVED`, exit 2), and
current builds are recorded through `record parts|rig|direction` and published
through `job open --current parts|rig|direction`. Existing numbered and draft
records retain their historical Phase 1 publications below (now opened view-only with
`subjects: []`):

| Historical writer | Published result | Historical Review subject |
| --- | --- | --- |
| 1.x draft recorder | The labelled draft, C4 input inventory and retained output | `draft` selector (now view-only; historical asks carried `parts-verdict` or `parts` checkpoints) |
| 1.x rig registrar | The recorded rig, retained review package and toolchain lock | `rig` selector (now view-only; historical asks carried `review-verdict` for `rig-review` and sign subjects) |
| 1.x post direction writer | The recorded post, direction document and retained rig package | `post` selector (now view-only; historical asks carried `review-verdict` for `direction-review`) |
| `advance rig-review` | The current live rig at the entered review stage | `current` or historical `rig` selector |
| `advance direction-review` | The current live post at the entered review stage | `current` or historical `post` selector |

The sign subjects are the `signoff` and `checkpoint` subjects of
[Live sign-off routes](#live-sign-off-routes).

Writers produce `review-live-v<N>.json` over the existing model and original
direction bytes, using project-relative paths. Its title is `rig v<N>` or
`post v<N> (rig v<R>)`, so Review's previous/current publication notice names
the exact versions. A post needs the rig's complete retained review package.
Package-less option, plan, scene and stage-only writes await Review's separate
package-less-result contract. Act ingestion belongs to create#182.

The reader takes plan step hashes from create's `stepHash`, binds the retained
package against its recorded file hashes, and calls the installed public Parts
enumerator on the recorded `review_package.from` producer root. Its manifest
must match the packaged manifest hash, and every packaged PNG must match too.
Registration copies every image returned by Parts' public enumerator into its
retained producer output and records it in `review_package.files`. Historical
packages retain their existing file declarations, including their earlier
sibling omissions. Their recorded producer root remains the read path.
A package without `from` uses its own `out` directory. Its `images` preserves every returned row, role, duplicate path and
position. The enumerator version is read from the installed package metadata.
Review re-enumerates and validates the supplied identity under API@2/act@2.

## Commit and recovery

Open the current selector to publish a recorded output. The recorded rig and
fresh motion are checked at `advance direction`. Stage moves leave the existing
page open. Open the desired selector again when ready to show the result.

For current direction, Create verifies each file in `current.direction.files`
against its recorded bytes and SHA-256. The published package declares the
compiled model and its image pages, the direction document, the original
painting when present, and the scene report when it supplies an authored
idle camera track. Parts diagnostics such as `check/idle_frames` and
`check/extremes` remain sealed in the project record. The image and geometry
bytes there support reinspection of the Parts verdict. A hash and the
producer command identify those bytes and how they were generated. Reinspection
still needs the original evidence files.

`job open --current direction` checks the known package files plus the generated
manifest and `project.json` before writing a publication manifest or creating
an outbox entry. The limits are 64 MiB per file, 256 MiB total, and 4,096 unique
files. Review also accounts for its discovered inputs, including interview
assets, and makes the final admission decision. See
[Review retained-source limits](https://github.com/rig-c/review/blob/v5.7.0/docs/REVIEW_PACKAGE.md#model-free-record-mode-and-source-seam).

The outbox retains committed publication work until Review acknowledges
it. Pending entries keep their identity and generation across retries,
including acknowledgment loss. A write that already committed can report
`WARN JOB_PUBLISH_PENDING` and leave the committed result in place.
A refused record write preserves the previous record bytes.
`interview --check` reports unresolved publication holes.

Restore the host and named source files, then run `job reconcile`. It
checks the retained publication bindings and clears acknowledged entries
without rewriting the project record. Pending publications can block
other bound work and ordinary close. For a recorded failed publication,
`job close --retire-refused` archives the failed receipt. When unfailed
work remains the job stays open for reconciliation. See
[Job retirement](JOB-RETIREMENT.md) for the close and discard rules.

Older jobs may have retained numbered or record-only outbox entries.
Their immutable receipts continue to govern recovery and replay. A
historical pending ask concerns that job and its state. It is independent
of progress through the current four steps.

## Host attachment and delivery

Before attaching, the writer compares root, state directory, fingerprint,
reviewer, callback IDs, schemas and installed enumerator version with the
frozen private binding. A mismatch produces a pending receipt containing the
differing field and both values. The writer loads Review's public
`startJobHost` facade and publishes through its in-process `ports.handleJobApi`
with bootstrap agent authority held only in memory.

`job open` stores the bound listener's `listenerIncarnation` in the private
binding when Review returns an attested `attachment`. A `null` attachment from
ordinary reuse means "not strictly attached": it is not an error and nothing
is reinstalled. Every later attach is Review's strict reuse-only POST, with
`reuseOnly.expected.{jobId, origin, listenerIncarnation, binding}` taken from
the locked binding, so Review never starts a replacement listener for a
reconcile. A refused attach keeps Review's `reason` and `phase` in a
`JOB_HOST_ATTACH_REFUSED` pending receipt, including `incarnation-missing` for
a host that predates the token. A field-level mismatch keeps its `field`,
`expected` and `actual` values in `JOB_HOST_REUSE_MISMATCH`. A reuse-only
attach never writes the binding.

When an open Review host advertises progress, Create reports milestones while
ingesting live acts, preparing drafts, versions and review packages, checking
or advancing the project, planning its next actions, and preparing a
publication. The page shows the latest line while progress is active. Create keeps the
sequence in the private job directory across CLI invocations. Review clears
the display when a publication, ask or close commits. Commands continue with
their usual output and exit status if the host is absent, lacks the capability
or refuses an update.

Cross-process subscription delivery uses a **30-second server wait cycle**.
Scheduling, transport and rendering add elapsed time. Review 2.8.0 defines
`jobWaitLimitMs = 30_000` in `src/job-api.ts` and reads durable events
after the timer in `src/job-session.ts`. The window's previous/new label
notice is implemented in `web/job-session.ts`.

Review 2.8.0 carries answered scene-context choices and historical reader
diagnostics in `publication.interview` (`rig-review/job-interview@1`), and
refuses invalid or stale editable `pending_options` sets with
`JOB_RECORD_INCOMPLETE` before this reader runs.

## Finalized verdict ingestion

Historical verdict receipts remain readable and checkable. Current publications ingest comment-only acts. Numbered verdict writers and Review-act signoff and pick ingestion have retired.

`rig-create review` and `rig-create parts-review` are retired (`NUMBERED_WRITER_REMOVED`, exit 2), and
Review-act signoff and interview-pick flags are retired
(`SIGNOFF_FROM_REVIEW_REMOVED`, exit 2). This includes the historical
`signoff --checkpoint --from-review` form. See [retained checkpoint
signoffs](#retained-checkpoint-signoffs) for the 3.0.0 checkpoint retirement.
Live comment acts (`rig-review/act@10`) ingest through:

```sh
rig-create comment --from-review <actId> [<project>] [--config <working-config>] [--json]
```

The synchronous comment writer uses its private #184 binding to fetch the finalized act
from the exact loopback job API. Its subprocess receives no Review state path or
host callbacks. It opens no host and carries no producer storage file. The grant
travels in Authorization, and the private process transport uses stdin/stdout.

The shared reader checks `rig-review/job-api@2` for semantic API responses and
retains validation of historical stored `review-verdict`, `parts-verdict`,
`interview-picks`, `checkpoint` and `signoff` receipts in `project.json.review_acts`
(including `act@2` through `act@9`), checking the act's Parts enumerator version
against `>=2.25.0 <4.0.0`. API@1 and act@1 are refused without migration.
Relay interview answers with `interview-answer --owner-chat` and volunteered
stage signoffs with `signoff <stage> --owner-chat`, including the owner and
relay attribution. Record step progress with `step-status`.
`job acts` marks un-ingested finalized `interview-picks`, `signoff` and `checkpoint`
acts unavailable with `SIGNOFF_FROM_REVIEW_REMOVED`, and finalized `review-verdict`
and `parts-verdict` acts unavailable with `NUMBERED_ACT_RETIRED`. Image-review
has no create version writer mapping. Described correction and mesh-edit retain
Review's reserved status.

`approved`, `changes-requested` and `pending` map to the existing verdict
vocabulary `accepted`, `bounced` and `provisional`. Host-attested owner maps to
`by: user`, and delegate maps to `by: delegate`. An interview pick or a sign-off from
an owner host opened for the agent (`--reviewer agent`) records the agent's id
as `by` instead, so it refuses as a pick (`INTERVIEW_CHOICE_INVALID`) or a
sign-off (`SIGNOFF_NOT_HUMAN`) and is never recorded as the owner's act. A
verdict from such a host refuses the same way: a rig, post or draft verdict
with `REVIEW_NOT_HUMAN`, and a parts verdict with `SIGNOFF_NOT_HUMAN`.
Create cannot tell an agent driving a page opened for the owner's own id from
the owner, so that act keeps the role mapping.
The complete reviewer identity,
authority, original words, time and source remain in the immutable act receipt.
Verdict ingestion records the verdict and exact act JSON. Signoff and stage advance require their own
separate writer invocations.

### Source checks and replay

The #184 job/write lock spans fetch, validation and commit. Every first ingest
and replay checks the explicit selector, retained model, direction, package,
plan step identities, Parts manifest and declared image hashes against current
files. Create never reconstructs Review's composite `sourceHash` or producer
measurements. `source.projectHash` remains exact publication provenance inside
the retained act. Later unrelated signoffs can change project.json without
invalidating a displayed version.

A successful publish now retains an owner-only acknowledged receipt beside the
outbox in `.rig-create-review/acknowledged-publications/`. It records the job,
publication ID, generation, request ID, selector and #184 `publicationVersionHash`
before the outbox entry is removed. `JobAct.publicationId` links first ingest to
that receipt. A changed version entry refuses `REVIEW_ACT_SOURCE_STALE`. When
private receipts are absent, including after a clone, ingest emits
`REVIEW_ACT_VERSION_UNVERIFIED` and still checks every explicit source binding.
The JSON command result carries `warnings[]`, and the text result prints the
named warning. This warning describes the skipped first-ingest version-entry
comparison. It grants no exemption from the explicit source checks.

The versioned record's `review_acts[]` stores `rig-create/review-act@1` receipts
keyed by `(jobId, actId)`. Review verdicts retain the exact raw export bytes as
`bytes`, their SHA-256, the version and verdict index, the pre-append
version-entry hash. Historical semantic-API receipts keep their original
encoding. No act has a self-hash.

`comment --from-review <actId>` fetches the raw act JSON with the consumer
grant and retains comment receipts in `review_acts[]`. Historical rig and draft
verdict receipts remain retained under `evidence/v<N>/` or
`evidence/drafts/<id>/`.
An act can carry a still identity, and Create leaves that metadata in the
JSON without fetching its PNG. Historical numbered receipts retain their
`added_evidence` array and corresponding still record. Historical draft
receipts retain their still binding, including its digest check when replayed
or carried into a registered rig.
The result and receipt are validated with the checker, fsynced and atomically
replaced together. Refusal preserves project.json bytes. `check` validates the
receipt hash, immutable act and linked verdict, including words and authority.
Historical receipts are checked against retained evidence, independently of
whether their sources are still current.

An unchanged replay reports the existing verdict without rewriting the record.
Replay discounts verdicts and exact historical still entries appended by ingestion after
its recorded verdict index when comparing the pre-append version-entry hash. Other original version fields and
prior verdicts remain covered. Source changes refuse `REVIEW_ACT_SOURCE_STALE`
with the recorded verdict untouched. This implements create#182's C4 ruling
against the installed dedupe-first order in Review 2.8.0 `src/job-contract.ts`. C4's source-check requirement is recorded in create#182's
“C4 act-side checks” ruling and review#501. [Create ruling](https://github.com/rig-c/create/issues/182), [Review C4](https://github.com/rig-c/review/issues/501).

### Isolation evidence and legacy inputs

The path test starts the host with relocated state, excludes its actual state
path from the writer binding, and guards filesystem calls in the writer and
fetch subprocess against that state path. It exercises the producer-bound
chain checkpoint's rig verdict over the loopback API. Separate-UID filesystem
unreadability is not measurable in this local test environment. The guarded
path test establishes the accepted consumer access boundary.

Legacy file-based records remain readable by `check`.
Live owner comments ingest through `comment --from-review <actId>` and preserve
the fetched act directly. Already recorded reopen acts remain checkable alongside their
`reopens[]` entries. An un-ingested reopen act produces
`REOPEN_ACT_RETIRED` in `job acts`. To correct an interview answer,
register a new set with `interview-options` and relay the owner's choice
with `interview-answer`. For an artifact change, record the owner's correction
with `amend`. After a retained numbered post is bounced, `next` offers
`amend direction-review` using the original target identity. Follow `next`
to update the scene and direction specs, compose,
and run `record direction --from <dir> --direction specs/direction/direction.json --answers-feedback <version>:<verdict>`
to bind the replacement direction output to the bounce.
[Forward amendments](PROJECT.md#forward-amendments).

## Live sign-off routes

Current signoffs are optional relays of actual owner chat. Create's current
publications are view-only for options, plans and outputs.

Review 4.22.0 disabled fresh `signoff`, `checkpoint` and `interview-picks`
asks with `JOB_ASK_INVALID` and submissions with `JOB_ACT_KIND_DISABLED`.
The numbered verdict routes below describe retained evidence. Relay new
owner approvals and interview answers through
Create's writers with the owner's `--by` and
`--owner-chat <words file> --said-at <ISO date> --relayed-by <operator>`.
[Review 4.22.0 changelog](https://github.com/rig-c/review/blob/v4.22.0/CHANGELOG.md#4220)

### Historical subjects and stored-act ingest

Older draft and rig package publications declared `signoff` and `checkpoint`
subjects for the effective stage under the rules in `src/signable.ts`:

- A `checkpoint` subject identified an enabled step in its execution stage.
  The checkpoint writer uses the same eligibility rule.
- A `signoff` subject identified an unsigned stage that closed by sign-off.
  Rig-review used the rig publication's selector to target the signature.
  Direction sign-off used a separate source-linked record page. Plan-bound
  signatures also bound the displayed plan steps.

Review 2.8.0 required a declared subject (`bindJobAsk`, `src/job-act.ts`)
and checked that `project.json` matched the published bytes
(`assertJobSourceCurrent`, `src/job-source.ts`). The earlier rig and parts
flows could ask for separate sign-off on a publication with the appropriate
record bytes. Already recorded receipts from those flows remain validated by `check`,
while un-ingested finalized acts report `SIGNOFF_FROM_REVIEW_REMOVED` or
`NUMBERED_ACT_RETIRED` in `job acts`.

`job reconcile` keeps the declared subjects in the acknowledged receipt.
When checking or fetching an act against an acknowledged receipt, Create compares
the act's subject with that list and refuses one the publication did not declare
(`REVIEW_ACT_SUBJECT_UNDECLARED`). A receipt without the list, or no receipt at
all (a clone), leaves only Review's ask binding.

### Asks

Historical ask protocol. The job ask commands have retired and current publications carry zero ask subjects.

Declare [owner language](PROJECT.md#owner-language) before starting a new
live publication. Record-backed asks display the authored plan and option
set copy verbatim. Create submits subject identifiers to Review, which
supplies the control labels and other interface copy in its own language.
Review uses the option set's question ID as the heading and the authored
`asks[].prompt` as the question wording.

Create previously asked for each eligible verdict subject when it acknowledged
a publication. With `capabilities.askBatch: true`, it batched up to 64 eligible
subjects per call. Current option-set and plan publications declare
`subjects: []` and show the material for viewing and comments.
Historical publications used the `draft`, `rig` and `post` selectors.
Today these selectors publish view-only with `subjects: []`. The historical
ask process held Review's agent authority in memory, so the ask needed no
other transport. The authority never enters argv, the environment or a project
file, and agents never handle it. A subject already asked on that publication,
pending or answered, is not asked again (create reads the job's own `pending`
events), so a retry or re-open shows no second control. A new publication
supersedes the previous one's pending asks, as Review defines.

An ask Review refuses never makes the acknowledged publication pending again.
The historical publishing command reported `JOB_ASK_REFUSED` with each
refused subject and Review's code.

### Current owner-chat routes

Relay a signoff only if the owner gave one. The `signoff` argument is the
receipt identity.

| Current work | Optional owner-chat signoff |
| --- | --- |
| `parts` | Prepare `structure-snapshot` and use `signoff parts-review` to bind the relayed words to `current.parts`. |
| `motion` | Use `signoff rig-review` to bind the relayed words to `current.rig`. |
| `direction` | Use `signoff direction-review` to bind the relayed words to `current.direction`. |

Enabled checkpoints retain their `parts`, `rigging` or `post` signature
identities, and historical plan signatures keep their original stage IDs.
Follow `next` for progression. Neither checkpoint nor stage signoffs gate it.

Record fresh motion from the bound rig, then `advance direction`. If using
Review, share the recorded rig's link once in chat at the handoff. In
`direction`, propose the plan, register the background and ask for one
`post_composition` choice. Offer its camera and take length in chat, then relay
the pick with `interview-answer --owner-chat`, the displayed set hash and
explicit option IDs. Retained `post-interview` option sets keep that identity.

Use `job open --question <id>` to show a registered pending set, or
`job open --questions` to show several on one page. These publications carry
`subjects: []` and support viewing and comments. For a retained
changes-requested verdict, follow `next` for any replacement choice and output.
Unanswered historical asks are superseded on publication. Finalized acts
awaiting resolution can still hold a replacement with `JOB_ASK_PENDING`.

Un-ingested finalized `interview-picks` acts on legacy pages are listed by
`job acts` as unavailable (`SIGNOFF_FROM_REVIEW_REMOVED`), naming the
`interview-answer --owner-chat` replacement. Already recorded `interview-picks`
receipts in `project.json.review_acts` (at `rig-review/act@2`, `act@4`, and
`act@6` with ordered comments and `feedback_route` `{question, comments: [{order, text, anchor?}]}`)
continue to be validated by `check`, which refuses a route mismatch with
`REVIEW_FEEDBACK_ROUTE_INVALID` and warns `REVIEW_ANSWER_COMMENTS_UNROUTED` when
an `act@6` receipt has comments and no route. Preserve that receipt and read its
comments in `bytes` under `value.comments`.

`next` and `next --json` show one `REVIEW_ANSWER_COMMENT_ROUTED` warning and
agent move per open routed comment. The warning includes the question, order,
exact text, any serialized anchor and receipt path. Use the source identity
in the move and put the operator's explanation in a reason file.

```sh
rig-create interview-answer <source-question> [<dir>] --close-comment \
  --job <job-id> --act <act-id> --order <order> --by agent \
  --reason-file <file> [--resolved-by-answer <question>]
```

Use `--resolved-by-answer` when a later completed local answer or guide
resolves the comment. The closure binds the exact answer revision, so the
project retains the evidence in answer history if that answer is superseded.
For a no-change resolution, omit the flag and explain the reason in the file.
The writer records the resolution in `interview_comment_closures`, separate
from the original Review receipt. Replaying the same closure is a no-op.
After a valid closure, `next` drops that comment's warning and move. Closing a
comment records agent work. Owner answers and approvals still follow their
existing routes, and version `FEEDBACK_OPEN` counts continue to track bounced
verdicts.

In `rigging` and `direction`, record the answer first, then revise each earlier
step that rests on it before sharing the revised plan in chat. Compare
the step with the effective guide's recorded `at` even when owner chat carries
an earlier `said_at`. For previously completed work, `next` asks for an owner
amendment when needed, then prints the `plan replace` command that retains
the completed definition and execution history.

After recording a pick, run `interview --check` and follow `next`.
Grouped and single-set option publications are available for viewing and
comments in [Review 5.7.0](https://github.com/rig-c/review/tree/v5.7.0),
including the multi-set route from [Review #1004](https://github.com/rig-c/review/issues/1004).

Stored interview sign-off acts retain the plan carrier from
[Review #803](https://github.com/rig-c/review/pull/803). That carrier identifies
non-empty displayed plan steps and the signature approves the interview answers.

The historical publication and first ingest used the same full `checkProject`
function as `interview --check`. An unclean record refused
`INTERVIEW_SIGNOFF_NOT_CLEAN` and an empty plan refused
`INTERVIEW_SIGNOFF_PLAN_REQUIRED`. Ingest checked the record hash, displayed
plan identities and interview phase. Immutable replay returned the stored
signature before stage checks.

A retained plan publication in the direction phase names its picture as
`planPicture: {path, sha256}`
([Review #983](https://github.com/rig-c/review/issues/983), issue #665). It is the
first `.png`, `.jpg`, `.jpeg` or `.webp` row of the newest live `kind: "post"`
version, read from `evidence` (newest first) and then `outputs`. The path and
SHA-256 are the record's own, and the file joins `files` like any sealed read. A
record without such a row, or whose named file is absent, publishes no field, as
before. Earlier stages and option sets never carry it. The field needs a served
Review with the #983 contract, which the release-pinned
[Review 5.7.0](https://github.com/rig-c/review/tree/v5.7.0) supports.
A Review host without that contract refuses it with `JOB_SOURCE_MISMATCH`.

## Rig approval in one sitting

Historical numbered workflow.

`rig-create review` is retired (`NUMBERED_WRITER_REMOVED`, exit 2), and fresh
numbered rig publications declare `subjects: []` (view-only). `check` continues
to validate historical folded rig approval receipts in `review_acts[]`, where
the optional `review_acts[].signoff` index binds the signature in `signoffs[]`
to its approved immutable act (`by`, `at`, exact words, and version/verdict/package
target). Old verdict-only receipts remain verdict-only.

## Parts drafts and independent verdicts

Historical numbered drafts and stored verdicts. Use current parts and comment acts for new work.

```sh
rig-create job open <project> --draft <id> --reviewer <id> --role owner
```

`draft-rig` is retired (`NUMBERED_WRITER_REMOVED`, exit 2); record new parts
outputs with `record parts --from <dir> --config <file>` and open them with
`job open <project> --current parts`. Stored `drafts[id]` entries remain
readable, hashed by `publicationVersionHash` with the existing serialization,
and failed historical publications still retry through `job reconcile`.

`job open --draft <id>` publishes `review-draft-<id>.json` with a labelled draft title, an
entry-hash revision, the recorded compiled model when available, declared image
references, and read-only rig/motion/mesh-report artifacts, always view-only
(`subjects: []`). Standalone output without a compiled model uses Review's
optional-model manifest form. The host reader supplies the draft selector, part
IDs and the exact C4 Parts enumeration over the recorded draft input. Config,
config inputs and retained outputs are sealed as publication files. Producer
bytes are read and hash-bound. Publication performs no build or producer
measurement.

The manifest, and any historical `review-rigging-draft-<id>.json`, sits at
the project root beside `project.json`. It is written by `job open --draft <id>`
and by `job reconcile` (alongside manifests retained from earlier bound draft
writes). It is live state,
not scratch: projects commit it, and init's `.gitignore` does not ignore it.
Each draft ID has one file for the project's life. Publishing the same draft
again leaves identical bytes alone, and no command, `job close` and retirement
included, deletes it. Only a retained legacy or orphaned form is rewritten; any
other difference refuses `JOB_PUBLICATION_INVALID`.

`rig-create parts-review` and `signoff parts-review --draft` are retired
(`NUMBERED_WRITER_REMOVED`, exit 2). On `current.parts`, prepare
`structure-snapshot` and relay any owner chat sign-off with
`signoff parts-review --owner-chat ...`. `check` continues to validate
historical `parts-verdict` receipts in `review_acts[]` (both `act@2` semantic
receipts under `evidence/review-acts/` and `rig-review-parts-verdict/1` or `/2`
CLI receipts under `evidence/review-reads/`) against their recorded draft,
Parts manifest/images, config, config inputs and retained outputs. Changed
source files refuse `REVIEW_ACT_SOURCE_STALE`.

## Sealed checkpoint attachments

Historical attachments and validation. The current loop has no checkpoint approval requirement.

The lossless table command is still available for producer evidence.

```sh
rig-create checkpoint-table --file evidence/classification.json --rows pairFrames --out evidence/checkpoint-table.json
```

`checkpoint-table` converts every object in the selected top-level array into
one row, preserving input order and all columns. Columns follow the first row's
key order. Every later row must have the same keys. Nested objects and arrays
become JSON text cells. Scalars retain their values. The command validates the
complete signed table grammar and size before writing, preserves the producer
source, and refuses to overwrite different output bytes.

Historical `plan.checkpoint_evidence` holds an ordered list of
`rig-review-checkpoint-evidence/1` packets. Each packet declares `checkpointId`, `planStepId`, ordered
`tiles[{id,label,path,sha256}]`, `table{path,sha256,label?}`, `routesText` and
`recommendationText`. Paths are literal project-relative asset paths. The table's
raw UTF-8 JSON has exactly `schema`, `columns` and `rows`, with schema
`rig-review-checkpoint-table/1`. Labels, all ordered rows, routes and recommendation
text remain verbatim. The declaration contains the table seal and optional label.

Each checkpoint ID equals its existing plan step ID. The checker validates
the historical declarations and their exact asset seals. New attachments through `checkpoint-evidence --file` were retired in 3.0.0
and refuse with
`CHECKPOINT_EVIDENCE_ATTACHMENT_REMOVED`. Share producer evidence with the
current step plan for viewing.

Use `checkpoint-evidence --clear` to remove a retained attachment before
editing or removing its plan steps. Clear leaves the asset files in place.
Its JSON result is `null`. Repeating clear on an absent field writes nothing.

The trusted record-plan and package readers include `checkpointEvidence` whenever
the record carries sealed packets, without declaring a checkpoint ask. Every supplied asset enters the
trusted closure with its exact path and raw SHA-256. Record option sets omit this
extension. Historical absence emits no evidence field. Review's signed extension
owns full PNG decoding, source/instance hashing, retained delivery and EN/KO owner
presentation. Runtime publication requires that extension in the served Review.

A rig publication also carries `chestLandmarks` for Review's chest editor
when the rig build's own config gives a part a `contour.bust` spec. On
`job open --current rig`, a producer-recorded rig's publication includes its
bound config file, and the editor requires Review 5.2.0 or later. Each
row copies that spec as written, with the config's SHA-256, and binds the part's
setup mesh attachment (default skin, the slot's `setup` attachment, the hash of
its stored entry) and the model stage. A bust spec whose part has no setup mesh
in the retained model refuses `JOB_PUBLICATION_INVALID`. A rig without a bust
spec, a post and a draft publication carry no field, and Review shows the chest
editor as read-only. Reviews before act@9 drop the field.

Ingest a current-rig chest-landmark comment carrier (`act@10`) with
`rig-create comment --from-review <actId>`. It defaults to the rig's recorded
config. An explicit `--config` must name that same path, and the file must
match the recorded SHA-256. A numbered rig still takes
`--config <working-config>` on first ingest. Historical `act@9` receipts in
`review_acts[]` continue to validate in `check`.
On first ingest, Create matches the original publication's ID, source hash and
chest row identities using the live Review event stream. Each seed binds
the published config SHA-256. The working config must be a
project-relative regular file outside `evidence/`, `derived/` and `outputs/`,
with no symlinks, hardlinks or `..` components. On a numbered rig its bytes
must match the frozen `registration.config_source.sha256`. Create records
the working path and its pre-edit SHA-256, retains the exact act bytes, and
records the comment entry.
Mesh edits in a comment carrier follow the mesh correction route. Drafts have
no chest-landmark carrier ingestion route.

The comment writer prints two commands to run in order from the project root.
`rig-create next` also prints them for numbered rigs. `rig-parts bust-landmarks --from-act`
uses the retained act, the rig's Parts directory and the working config
with `--write-config`. Keep its landmarks JSON and the adjacent
`.provenance.json` sidecar together under `evidence/`, outside the parts
directory. `rig-parts propose` uses the same parts and working config
(`--write-config <working> --bust-landmarks <landmarks>`), the recorded
painting and a disposable output directory, without `--full` or `--head`.
Parts may report `BUST_LANDMARKS_*` from the first command or `PROPOSE_BUST_*`
from the second.

For Create's parts-bound package publications, Review metadata currently requires
a PNG original painting. An SVG source reaches the PNG-only Parts view loader
and refuses with `JOB_SOURCE_MISMATCH` from `PARTS_PAINTING_PNG` before projecting
checkpoint evidence. The PNG-positive and SVG-refusal regression cases cover
this boundary. [Review #636](https://github.com/rig-c/review/issues/636)

### Retained checkpoint signoffs

Checkpoint signoff writing via `signoff --checkpoint` was retired in 3.0.0.
Record progress with `step-status` and finish an older checkpointed step at
`done`. Use `signoff <stage> --owner-chat` for volunteered stage signoffs.
`check` still validates stored checkpoint signoffs and passed `act@2` and
`act@4` checkpoint receipts in `review_acts[]`.

### Withdrawn checkpoint subjects

`plan checkpoint-withdraw` was retired in 3.0.0. `check` reads the stored
withdrawal journal when validating historical progress. In older publications,
the journal suppressed the matching checkpoint subject. Current publications
carry sealed packets for viewing without opening checkpoint asks.


### Execution-bar policy journal

`plan bar-amend <id> --by <operator> --reason-file <file> --quote-file <file>
--bar-file <file>` records an explicitly authorized operator policy with its
exact quoted words. It creates no Review act or signature, changes no original
step approval hash and adds no Review panel, subject or gate. This narrow policy
operation does not replace the Review path for any other human decision.
The bound journal and effective-bar rules are in PROJECT.md, "Operator amendment
of an execution bar". Existing publications are not refreshed by this writer.
