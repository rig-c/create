# The interview

One plan per user step puts the agent's proposed choices in front of the
owner early. Make each plan about the whole figure, write it in the
[owner's language](PROJECT.md#owner-language), and tell the owner the plan
once in chat. Use Review to look at current results and discuss them.

The plan guides agent decisions. In `direction` the owner chooses one
composition in chat, with its camera and exact take length. Keep the shown
set and the owner's exact words. Feedback and any signoff are optional
records of what a person said. Earlier per-ask answers and numbered verdicts
remain readable.

## The user's four steps

| User step | Project stage and plan ID | What to discuss |
| --- | --- | --- |
| Parts and meshes | `parts` | Source, layers, split and projection. |
| Rigging interview | `rigging` | Bones, deformation, constraints and depth turn, against the current parts. |
| Rig and animation | `motion` | Motion, timing within the rig, and readings over the full loop. |
| Direction | `direction` | One composition choice in chat, including the camera and take length, against the recorded rig. |

The [current worked example](../templates/example-current/project.json)
shows record shapes. The [historical interview](../templates/example-interview.md)
documents the old question-by-question workflow.

## Step plans

New work does not ask question by question. For each of the user's steps the
agent writes **one plan** for the whole figure (what it will do and why) and
proposes it at once. The person reads it and says what they think, in chat or
as Review comments. That feedback is discussion: no writer, check or `next`
move waits for it, and the agent may revise and propose the plan again at any
time. An example rigging plan is `docs/examples/step-plan-rigging.md` in the repository.

A plan is one page of plain sentences in the owner's declared language, and its
sections are fixed, in this order: a short summary; what will be done and why,
area by area; what is left out; then the proposed direction where applicable.
No check reads the sections.

| Step | Questions the plan answers |
| --- | --- |
| `parts` | `rig_type`, `reference`, `seethrough`, `assemble` (everything placed at `interview` in the split order) |
| `rigging` | `turn`, `bones`, `meshes`, `constraints` and any other rig waypoint |
| `motion` | `motion` |
| `direction` | Propose the plan and ask for `post_composition` in chat. Relay the concrete pick with `interview-answer --owner-chat`. |

For current plan rows completed from 2026-12-03 18:00 UTC, record the output
before marking the row done. Missing evidence for earlier completions warns
on `check`. Advances from the cutoff check completion and evidence at the
relevant stage boundary, including after a row was reopened or replaced and
when `motion` advances directly to `accepted`.

- A planned `seethrough` row needs a verified run folder with a readable
  `layers.json`. For See-through layers, use
  `rig-create derived add --source <actual-layer-source> --file <folder>` with
  the registered painting or its selected, verified opaque working copy,
  whichever produced the layers.

  For authored layers, register the PSD with `rig-create input add <PSD>
  --origin <origin>`, then run `rig-parts layers --export <folder> <PSD>` and
  record the export with `rig-create derived add --source <PSD> --file <folder>`.
  Parts' `layers.json` carries no source path, hash, or input format. Use the
  PSD from the export invocation, or export again to a fresh folder if the
  source cannot be confirmed. The PSD path and hash must match the input
  registration. The derived record binds the run files by hash. The flattened
  painting passed to Parts `assemble --source` is the assembly reference.
  See Parts 2.81.1's [For artists: your own layered file](https://github.com/rig-c/parts/blob/v2.81.1/docs/AUTHORING.md#for-artists-your-own-layered-file-issue-359)
  and [The correction loop](https://github.com/rig-c/parts/blob/v2.81.1/docs/AUTHORING.md#the-correction-loop-issue-359).
  Keep the run folder under `inputs/` when a clone must carry it.
- `motion` needs the recorded render. Render the recorded rig and run
  `rig-create record motion --from <render out>`. For an explicitly tracked
  row, then run `step-status motion done`.
- `constraints` needs an explicit physics declaration. Before the rig build,
  use `plan add`, `plan revise` or `plan replace` with `--physics-required` to
  store `true` or `--no-physics-required` to store `false`. A `true` declaration
  needs a positive count from the bound, successful packed Core build report.
  Zero and unreadable counts have distinct findings. Use `plan revise` if the
  plan changes, then build, check and record the rig. For a completed explicitly
  tracked row, run `step-status constraints in-progress` before revising and
  mark the row done after recording the rig.

For projects created on or after `DERIVED_PLAN_SINCE`, follow the short
`plan add <id> --by agent` moves from `next` for standard rows. Create
supplies their phase, order and answer links. Describe the work and expected
result once in the step plan. Compact rows omit `status` when written. Record
the current output to complete the covered rows. If an input change or a reset
makes the output stale, rebuild and record it again. Earlier projects keep
their recorded status workflow.

```
rig-create plan propose <step> [<project dir>] --file <plan.md> --by <drafter> [--input <path>]...
rig-create plan feedback <step> [<project dir>] --words-file <file> --by <who said it>
  --said-at <ISO date> --relayed-by <operator> [--comment-id <id>] [--sha256 <plan sha256>]
```

`plan propose` appends one entry to `interview.step_plans[]`:

| Field | Meaning |
| --- | --- |
| `schema` | `rig-create/step-plan@1` |
| `step` | `parts`, `rigging`, `motion` or `direction` |
| `path`, `sha256`, `bytes` | the plan file, kept in the project folder (for example `plans/rigging.md`), bound by the hash of its bytes |
| `inputs[]` | `{path, sha256}` of each registered `inputs[]` file and each `--input` the plan was written against (parts, a rig build) |
| `by`, `at` | the drafter and the writer's clock |
| `feedback[]` | what people said about this plan, in order |

The latest entry for a step is its current plan. Proposing the same bytes and
inputs again writes nothing; proposing changed bytes appends a new entry, and
earlier entries keep their feedback. There are no plan version numbers and no
copies of the file: the hash says which bytes a comment was about, and the
project folder's git history keeps the older text. When the plan file or a
bound input no longer matches its hash, the check warns `STEP_PLAN_STALE`
until the plan is proposed again.

`plan feedback` attaches the person's exact words to the current plan, or to
the one named by `--sha256`. Without `--comment-id` the entry is relayed owner
chat (`source: "owner chat, relayed"`, `owner_words`, `by`, `said_at`,
`relayed_by`, `at`); with it the entry is a Review comment (`source: "review
comment"`, `words`, `comment_id`, `by`, `said_at`, `relayed_by`, `at`).
`said_at` is when the words were said; `at` is the write. Relayed owner
feedback must be at or after the cited plan's recorded proposal time. Check
refuses a stored chronology violation on an entry stamped
`relay_chronology_checked` and warns for entries written by an earlier release. Words from `agent` are
refused because feedback records what a person said.

A current plan can cover silent guides for its step. `next` offers needed
plan values and executable work rows separately. If the proposed plan says
to ask the owner about something it covers, read that question from the
plan and ask it in chat. `next` shows the `plan feedback` command bound to
the proposed plan's hash. Use it to relay the exact reply, with the owner's
identity, the time they spoke, and the relay operator. An option set is
unnecessary for this route, and the stage can continue before the reply.
Read `next` again after
each write and before advancing. Record fresh motion before advancing to
`direction`. Then follow `next` to propose the direction plan, register the
background and register the `post_composition` set. Relay
the owner's pick from chat with `interview-answer --owner-chat`.
`interview-decision` refuses delegation of that choice with
`POST_OWNER_CHOICE_REQUIRED`. Earlier registered sets and recorded answers,
including `camera_depth` and `post_timing`, keep their bindings and checks.

A signature on a plan-covered question binds the step and hash of the
plan it was signed against. On the current path the retained plan entry
can still verify the signature after a new proposal. If a plan changed
since acceptance, `next` offers to check its effect on the outputs and
record the accepted boundary again. Numbered records still check approval
against the latest proposal.

Four parts and rigging values are read by code: `rig_type`, `assemble`,
`turn` and `meshes`. See `INTERVIEW_VALUE_READERS` in `src/stages.ts` for
the readers. These values drive CG checks, projection comparison, depth
turns and structure checks. Direction and scene citations use the recorded
post choices. Put each parts or rigging value in the plan in plain words
and record it as a delegation:

```
rig-create interview-decision <question> [<project dir>] --by agent --reasoning-file <file>
  --value-file <JSON file> --plan-quote-file <the plan's sentence>
```

The answer is `{delegated: true, by, at, source: "step plan", step_plan: {step,
sha256}, plan_quote, asks (waypoints), agent_decision: {by, at, reasoning,
value}}`. It needs no option set and no owner act. It fills only a silent
question (or replaces an earlier step-plan value) and needs a current plan for
its step. `next` offers this move from the stage that places the question onward
until the value is recorded, and `interview --check` (and `advance`) refuses a
silent plan-covered value from that stage onward as `INTERVIEW_VALUE_UNANSWERED`
(warning on step plans proposed before `INTERVIEW_VALUE_UNANSWERED_SINCE`;
`GUIDE_ASK_UNANSWERED` refuses missing projection and visible ground asks once an
`assemble` guide exists). The
check warns `STEP_PLAN_VALUE_UNSAID` when `plan_quote` does not appear in the
current plan file of that step. It uses a case-sensitive substring match after
collapsing whitespace runs to one space and trimming both texts. Copy the
plan's wording with the same case and punctuation. For `turn`, the accepted
values are
`{ "mode": "fixed" }`, `{ "mode": "depth" }` and `{ "mode": "depth", "body": true }`
(`TURN_VALUE_UNKNOWN` otherwise). For `meshes`, the value must be an object whose
only read key is `bust` (`{}` for the default bust, `"bust": "default"`, or
`"bust": { "excluded": true, "reason": "…" }`; any non-object value or other key
is refused with `MESHES_KEY_UNKNOWN`). Other covered questions stay
unanswered. A config section may cite a covered silent question as delegated,
or by a quote of its plan's text.

## Every item has an owner

These answer states describe the current composition choice and individual
answers retained from earlier projects. A current step plan can cover silent
guides as described above.

No answer is left empty for the agent to fill later. Each question ends in
exactly one of four states:

| State | Meaning | Who writes it |
| --- | --- | --- |
| `null` | No answer has been recorded. The current composition question opens in `direction`. Historical interview signoffs require the answers covered by that signoff. | — |
| user answer | The user's own words, verbatim, plus a normalised `value`. "None" is a user answer (`"value": "none"`), not a delegation: *there is no reference* is a decision. | the interviewer, from the user |
| delegated | The user said "auto" (or "you decide", or pressed a control that means it). The agent decides that item and writes its decision and reasoning into `agent_decision` beside the delegation. | the interviewer records the delegation; the agent fills `agent_decision` |
| not applicable | A prompt's `required_for` does not include the answered `rig_type`, or the pipeline for this project has no such section (a pre-layered input skips `seethrough`). Derived, not judged, so the interviewer may write it. | the interviewer |

Rules that follow from the table:

- **A delegated item stays delegated.** Signing the plan that shows the agent's
  decision does not turn it into a user answer. If the user wants it to be
  theirs, they answer it: the new answer replaces the old, and the old one moves
  to that question's `history[]`. Reason: a bounce on a delegated item is a cost
  the user chose, and the record must still say so after the plan is signed.
- **Record delegated values before using them.** Explain the value in the
  plan so the owner can see what a build will use.
- **A bounce is attributed to the items it is about.** Each verdict lists
  `on_items[]`: the answer ids it concerns and whether each was a user answer,
  delegated, or never asked ([§ Polish feedback](#polish-feedback)).
- **A changed answer needs fresh approval where it was signed.** A stored signature may
  have stale bindings after an answer changes. Rebuild the affected outputs
  from the new answer and relay any actual owner feedback separately.

`rig-create interview --check` is the machine check of these rules — refusing
by name every waypoint with neither a guide nor a delegation, every step that
rests on no answer, every stage moved without a sign-off; this document is the
contract it checks and [CHECKS.md](CHECKS.md) lists its codes. Delegation is a
pass for that check, never a hole: the refusal fires only on silence.

## Answer shape

New adopted projects use [per-ask choices](#per-ask-choices-interview2). The
examples in this section describe the preserved legacy sentence format.

Every record in `project.json` that a person made — an answer, a sign-off, a
verdict — carries the same three fields: `by` (who), `at` (when, ISO 8601) and
`verbatim` (the words used). One shape, so a reader never has to learn which
record calls the date what.

A user answer:

```json
{
  "delegated": false,
  "by": "user",
  "at": "2026-11-10T14:05:00Z",
  "verbatim": "Breath and blink. The scarf lifts when the wind comes.",
  "value": [
    { "motion": "breath" },
    { "motion": "blink" },
    { "motion": "scarf_lift", "note": "only with the wind" }
  ],
  "source": "interview, chat"
}
```

A delegated answer, after the agent has decided:

```json
{
  "delegated": true,
  "by": "user",
  "at": "2026-11-10T14:07:00Z",
  "verbatim": "auto",
  "source": "interview, chat",
  "agent_decision": {
    "value": { "passes": ["full", "head"] },
    "by": "agent",
    "at": "2026-11-10T15:20:00Z",
    "reasoning": "Blink needs the eyelids as their own layers; at full-figure resolution the face is too small for the split to find them."
  }
}
```

Not applicable:

```json
{ "not_applicable": true, "because": "rig_type = fullscreen.minimal", "by": "interviewer", "at": "2026-11-10T14:09:00Z" }
```

- `verbatim` is kept in the language the user used. `value` is the interviewer's
  normalisation of it; when the two disagree, `verbatim` wins and `value` is
  corrected.
- `source` says where the words were given (chat, a call, a note) so the
  record can be traced; chat is not a record — the decision is copied here.
  A **derived answer**, taken from words already on record instead of asked
  again, says so here ([§ Derived answers](#derived-answers)).
- A sentence may leave part of a waypoint open ("the rest is up to you"). Then
  the agent's choice for that part is written to `agent_decision` beside the
  sentence, with `covers` naming what it fills, and that part reads as
  delegated.
- A guide may grow after the interview: a sentence added from polish feedback
  or from an `x_` prompt goes into the guide's `additions[]`, each with `by`,
  `at`, `verbatim`, `value` and `source`. The original sentence is not edited,
  so a provenance `quote` taken from it stays findable; an addition is quoted
  the same way.
- A replaced answer moves whole into the question's `history[]`; the record
  never loses what was once decided.
- Collection members add a `basis` field to every answer
  ([COLLECTIONS.md § Inherited, overridden, own](COLLECTIONS.md#inherited-overridden-own)).

### Derived answers

Before asking, the interviewer reads what is already on record — earlier
answers, an intake note in `inputs/`, a reviewer's past verdicts — and takes
from it every answer those words already give. Only what is left is asked, in
one short message. Asking a user what their own earlier sentence already
answered is a cost the record could have saved.

A derived answer is an ordinary user answer; only `source` says where it came
from:

```json
{
  "delegated": false,
  "by": "user",
  "at": "2026-11-08T10:12:00Z",
  "verbatim": "Only the chest breathes; the hips stay where they are.",
  "value": [{ "motion": "breath", "note": "chest only, hips still" }],
  "source": "derived from inputs/intake.md"
}
```

- `by`, `at` and `verbatim` are those of the words on record — who said them,
  when, the exact fragment — not of the derivation. A reviewer's past verdict
  keeps the reviewer as `by`.
- `source` starts with `derived from` and names the record: a file under
  `inputs/`, an answer (`interview.waypoints[motion].guide`) or a verdict
  (`versions[v1].verdicts[0]`). The `verbatim` fragment is found in that
  record, so anyone can trace it.
- Only words are derived. An answer the record merely implies, and anything
  read off the image, is still a question.
- The message that asks what is left lists each derived answer in one line, so
  the user can correct it; a correction replaces it, and the derived answer
  moves to `history[]`.

For unadopted records no new field is needed: `interview --check` reads a derived answer as the user
answer it is, and a provenance `quote` taken from it resolves against its
`verbatim` like any other.

## Direction and exact words

In unadopted records, the split and direction are received in the user's own sentences —
"cut the bust, not the waist, and give it jiggle physics", "the hem moves in the
wind down to the knee" — not as a drawing or a form. The prompts below draw
those sentences out; they are not fields to fill.

- The sentence is the answer, stored `verbatim`. `value` is the agent's
  normalised reading of it and never replaces it. One sentence may answer
  several questions; it is stored once and referenced.
- Every part, effect, motion or extent a sentence names is a line the work is
  checked against: a part said to be cut must exist as a part; an effect said to
  be on a part (wind, physics, jiggle) must be on that part and on no part the
  sentence excludes; an extent ("down to the knee") bounds what moves. A
  sentence that says "must" is a bar, not a preference. Turning these lines into
  `@rig-c/core` `invariants` starts with the pure translator in
  [`src/invariants.ts`](../src/invariants.ts), documented in [INVARIANTS.md](https://github.com/rig-c/create/blob/main/docs/INVARIANTS.md).
  Its sourced entries and explicit gaps are reproduced in
  [`example-invariants/invariants.json`](../templates/example-invariants/invariants.json).
  Project/check/build wiring remains a follow-up; until then these lines are
  read at review against the version's provenance.
- Anything the agent shows back — the labelled split image, a motion sketch — is
  its reading of the sentences for the user to sign, not the user's input.

## Waypoints: where the guide attaches

A waypoint is a place the agent always passes while rigging, with the user's
guide waiting at it. The waypoints are not a hand list: **they are the top-level
sections of the `@rig-c/parts` config the work writes**, grouped by the decision
made there. A new config section is a new place a decision is made, so it joins
a waypoint (or becomes one) without anyone editing a list. The template's
waypoint list is a snapshot of the sections at the package version named in
`interview.question_set`; project creation is expected to regenerate it from the
installed package. `rig-create packages upgrade` moves that version and each
waypoint's `config[]` to the installed parts in its validated write.

Not every section is a waypoint. A section is one when writing it is a
**direction call** — something the user could have an opinion about before
seeing a build. Read from `@rig-c/parts` 2.4.0:

| Config section | Where it goes | Why |
| --- | --- | --- |
| `seethrough` | waypoint `seethrough` | how the painting is decomposed into layers |
| `assemble`, `limbs`, `scene`, `waist` | waypoint `assemble` | what becomes a part, where the cuts are, what the painting is, which outfit sets exist (`assemble.alternates` is a field of `assemble`, not a section of its own) |
| `bones` | waypoint `bones` | where bones sit, which parts get chains |
| `meshes`, `regions` | waypoint `meshes` | what deforms and what rides rigid |
| `constraints`, `stops`, `cloth` | waypoint `constraints` | what moves on physics and how far |
| `motion` | waypoint `motion` | what moves, how far, how fast |
| `turn`, `depth` | rigging waypoint `turn` | fixed view or head turn with depth; before rig, after approved parts |
| `key`, `generation`, `proposed_rig_scale`, `requirements`, `motion_seams`, `note` | not a waypoint | a name, a record of a run, a value the tool proposes, a path to a checks file, an observation, an annotation — none is a direction call. `requirements` is where translated guide sentences will land, not where they are asked. |

The agent writes the checks file named by the config's `requirements` path.
For a measuring pass, declare `setup_painting.rgb_tolerance` and named regions
with native-stage boxes `[x, y, width, height]`. Leave `required` unset or
`false` and omit any `max_pixels` budgets still to be authored. With Parts
2.81.1, run `rig-parts check --rig <rig-dir> --parts <assembly-dir> --source <painting.png> --requirements <file.json> --out <check-dir>`.
Use the directory holding `parts.json` and `parts/` for `--parts`, normally
`outputs/parts/rig`. Read `SETUP_MATCHES_PAINTING.regions[].pixel_count` at the
root of `<check-dir>/check.json`.
A region without a budget still reports its count with status `SKIP`. If the
counts are the basis for a no-regression budget, retain the report and record
which rig and painting it measured. An approved, independently authored budget
can be declared up front with its source and rationale. Author every region's
`max_pixels` and set `setup_painting.required: true` before the enforcing check.
With `required: true`, Parts refuses a missing `rgb_tolerance`, `regions` or
region `max_pixels` with `SETUP_PAINTING_REQUIRED_LIMIT`.
For a budget-only edit, rerun `check` on the existing rig. Editing only
`required` and the region budgets leaves the Parts 2.81.1 assembly digest
unchanged. That digest binds `rgb_tolerance` for seeded region takes and the
figure mask for busy, visible assembly. If `next` reports a stale output,
resolve the named cause before recording the checked rig. A legacy assembly
stamp with the old `requirements.setup_painting` row needs one reassembly.
Supply a positive `fps` when declared requirements sample an animation. Parts
has no default for those measurements. Create writes no config or requirements
file during init.

A section that cannot be placed on this table when it appears is a question for
the user before it is written. The table lives as data in `src/waypoints.ts`,
and the section list is read from the installed package, so
`interview --check` refuses such a section by name ([CHECKS.md](CHECKS.md)).

**Every waypoint the plan passes carries a guide — the user's sentences or an
explicit delegation. Nothing is decided silently.** The guide is one answer in
the shape above, stored on the waypoint (`interview.waypoints[].guide`). A
waypoint the plan does not pass is answered *not applicable* with the reason,
and is not asked. "None" is a guide: *nothing moves on physics* is a decision
about `constraints`.

Each waypoint has **prompts**: the questions the interviewer asks to draw out the
sentence. `rig_type` and `reference` frame everything and are asked first,
because `rig_type` decides which waypoints are passed and which prompts apply,
and `reference` decides what every review compares against.

| # | Waypoint | What the agent decides there | Prompts | Guide sentence, example |
| --- | --- | --- | --- | --- |
| F1 | framing | which waypoints are passed; the plan's outline | `rig_type` | *"A standing character, idle; she holds a lantern."* |
| F2 | framing | what reviews compare against | `reference` | *"The idle in our trailer, but slower."* |
| W1 | `seethrough` | how the painting is decomposed into layers: resolution, the head crop, the seed | `x_layers` | *"Keep the hat with the head; the lantern she holds is its own layer."* |
| W2 | `assemble` | which layers become which parts and in what draw order, where limbs are cut, what is authored new, what is kept under occluders, which outfit sets exist | `split_granularity`, `split_emphasis` | *"Cut the bust, not the waist."* · *"Keep her face exactly as painted."* |
| W3 | `bones` | where bones sit and which parts get chains (hair, coat tails, sleeves) and how long | `x_chains` | *"Two chains in the back hair, one in each coat tail; the scabbard stays rigid on the hip."* |
| W4 | `meshes` | which parts deform as weighted meshes and which ride one bone as rigid regions; mesh density | `x_deform` | *"The waist stays one piece that bends; the face is rigid on the head."* |
| W5 | `constraints` | which parts move on physics, how strongly, with wind and gravity, and where a chain must stop | `split_effects` | *"The hem moves in the wind down to the knee; the bust jiggles; the sleeves barely move."* |
| W6 | `motion` | the tracks (what moves, how far, how fast), the loop length, blinking; for a game-logic scene, the states | `motions`, `game_states` | *"A slow breath, about three seconds; blink now and then; the head does not sway."* |

[CRAFT.md](CRAFT.md) holds the craft notes: per waypoint, the default the
interviewer may propose ("Usually X — shall we?"). The interviewer may read one
out as a proposal; the user's reply is the guide, and a default nobody was asked
about decides nothing.

### Prompts

Each prompt keeps its `id`, its `text` and its `required_for`; for a `rig_type`
it does not apply to, it is skipped and the waypoint is still asked through its
other prompts. `source` says whether the prompt is part of the standard set
(`rig-create`) or was added for this project (`project`, see
[§ Questions outside this set](#questions-outside-this-set)).

| id | At | Prompt | Required for |
| --- | --- | --- | --- |
| `rig_type` | framing | What is this: a character rig — standing idle, complex motion, or a monster with its own moves — or a full-screen scene — minimal motion (breath, blink) or motion tied to game logic? | all |
| `reference` | framing | "Make it feel like this": a video, an existing demo, a game you have in mind? | all |
| `x_layers` | `seethrough` | What must the layer split keep together or apart, and what resolution, head crop and seed should the passes use? | all |
| `split_granularity` | `assemble` | Which parts are cut and how finely, in what draw order, with what authored new or kept under occluders, and which outfit sets? | all |
| `split_emphasis` | `assemble` | Which parts matter most — more detail, or kept exactly as painted? | all |
| `x_chains` | `bones` | Which parts get chains or stay rigid, where do the bones sit, and how long are the chains? | all |
| `x_deform` | `meshes` | What must bend smoothly as one piece, what must stay rigid, and at what mesh density? | all |
| `split_effects` | `constraints` | Which parts have special effects, how strongly and how far do they move, what gravity applies, and where must chains stop? | all |
| `motions` | `motion` | Which moves? Name each one, how far and how fast it moves, the loop length, and whether it blinks. | all except `fullscreen.game_logic` |
| `game_states` | `motion` | Which states and transitions, how far and how fast does each motion move, and how long is the loop? | `fullscreen.game_logic` |

Values the agent normalises a guide into, per prompt (the sentence stays the
answer):

- `rig_type`: `character.idle`, `character.complex`, `character.monster`,
  `fullscreen.minimal`, `fullscreen.game_logic`. Any other value is refused
  (`RIG_TYPE_UNKNOWN`). A `fullscreen.*` project is a CG build: its rig
  versions declare the three CG gates ([CHECKS.md § CG gates](CHECKS.md#cg-gates)).
- `reference`: a list of `{ "ref", "take" }`, or `"none"`. A file the user hands
  over goes to `inputs/references/` with its sha256 — it is an input, not
  documentation.
- `split_granularity`: `coarse` (only the parts a listed motion moves),
  `standard` (limbs and garments at joints), `fine`, or a part list.
- `split_emphasis`: a list of `{ "part", "want": "detail" | "untouched" | <text> }`,
  or `"none"`.
- `x_deform`: Create's code reads only `bust` from a `meshes` value (`{}` when
  omitted, `"bust": "default"` for a meshed bust with its own regions, or
  `"bust": { "excluded": true, "reason": "<the user's reason>" }`). A blank
  reason is refused (`BUST_EXCLUSION_UNREASONED`); a step-plan `--value-file`
  that is not an object or carries any key other than `bust` is refused
  (`MESHES_KEY_UNKNOWN`). Option-set fragments (`bend`, `rigid`, `density`) and
  legacy sentence fields (`meshes`, `rigid`) are descriptive guidance carried to
  the producer, not keys that Create reads;
  [CRAFT.md M2](CRAFT.md#m2-the-bust-is-meshed-unless-there-is-a-reason).
- `split_effects`: a list of `{ "part", "effect", "extent" }` — effect from
  `physics`, `wind`, `jiggle`, `rigid`, `still`, or free text; extent as said
  ("down to the knee").
- `motions`: a list of `{ "motion", "note" }`.
- `game_states`: `{ "states": [{ "name", "loop", "motions" }], "transitions": [{ "from", "to", "trigger" }] }`.

The full label map — every part outlined on an image with one label — is the
agent's reading of the `assemble` and `constraints` guides. Show the map for
context when discussing the assembly. Older records may have a signature at
the `assemble` checkpoint.

When the `assemble` guide is answered, tell the user, in plain words, that they
will see the assembled parts before anything is rigged, and why: a part with
nothing under its occluder, or a seam between two parts, is cheap to fix then
and expensive after every rig build made on it
([PROJECT.md § The parts are reviewed before rigging](PROJECT.md#the-parts-are-reviewed-before-rigging)).
Their sign-off is the verdict they save in rig-review's parts view: it is
recorded with the `parts-review` sign-off as evidence, and a part changed after
it means they look again.

<a id="post-production-asked-after-the-rig-is-accepted"></a>

## Post-production choices on the recorded rig

Use the [current `post_composition` option set](../templates/example-current/evidence/interview/post_composition.json)
as the example for a recorded rig. Its `current-rig` context binds `current.rig`.
The same example includes the [Parts compose scene](../templates/example-current/specs/direction/compose-scene.json)
and [direction intent](../templates/example-current/specs/direction/intent.json)
that carry the selected composition into direction.

Record the current rig and inspect it at a fixed view before discussing
direction. Share the recorded rig's Review link once in chat at the
rig handoff. After recording fresh motion and advancing to `direction`, offer `post_composition`
options in chat (`rig-create next` lists the concrete options and **Other**, leaving `auto` out of what it shows the owner). Each option describes the framing, background and what
plays, including the camera and exact take length. Register the inputs and
options and retain the direction plan before showing the set. The pick's
`said_at` must be at or after those records, including the tool's
`interview-options` registration time. A set registered by an earlier
release has no registration time: the pick is written with a WARN while its
bytes are unchanged, and re-registering the set records the time. Retain the option file, its raw hash
and the selected option ID. The writer stores the owner's words verbatim.
If the owner answers “you decide”, relay that delegation with
`--pick post_composition=<auto-option-id>` and `--owner-chat`. The writer
records the recommended option's ID and reason with `owner_delegated: true`
(`POST_DELEGATION_NO_RECOMMENDED` refuses if no recommendation exists). If
the owner selects **Other**, use their words to draft concrete options,
register a fresh set and relay the resulting pick. Keep reading `next`
through the direction work. Option sets keep the `post-interview` stage
identity in their evidence.

In a value option's `fragment.compose.character.offset`, write `[x, y]` in
canvas pixels. Positive x moves right. Positive y moves down and negative y
moves up. For example, use `compose.character.offset: [0, 60]` to move the
character 60 pixels down from `[0, 0]`.

A rebuilt rig carries a still-valid retained choice. If the rebuild
invalidates its camera or timing authority, follow `next` to render a new
composition set and relay one pick. Write the replacement direction with the
composition citation. Keep the original answers in the record as evidence.

Ask `turn` in `rigging`, against the recorded parts: “Should this rig
keep the painted view, or turn its head with depth?” Offer **Fixed view**,
**Head turn**, **Head and body turn** (when the body also turns), **Other** and
**Let the agent decide**. Fixed view records `{ "mode": "fixed" }` and adds no
depth step. Head turn records `{ "mode": "depth" }`, and head-and-body turn
records `{ "mode": "depth", "body": true }`; any value outside those three is
refused (`TURN_VALUE_UNKNOWN`, and invalid `body` combinations as
`TURN_BODY_VALUE_INVALID`). The agent records the chosen
route and reason in the `turn` plan step text. Draft that step in phase `rig`,
resting on `turn`, before the steps that run rig. Its bar reads the retained
producer reports. The default per-part sequence runs `depth-prepare`, a
separately supplied model (face normals, scalar depth for the other parts), then
`rig-parts depth-bind --map <numeric-map.json> --input <prepared.png> --part <name>`
immediately after each inference. Read parts' `docs/DEPTH.md` for the producer
contract. Reuse an existing map and its receipt only when prepared
`inputSha256` is unchanged; changed input requires new inference and a new map
filename. Never bind an old map to freshly prepared input or overwrite a receipt.
Then [record the depth-only Parts change](#record-a-depth-only-parts-change).

Offer fixed framing or a keyed camera path such as a push-in in composition
options. Historical question text and citations keep their original bytes.
Timed head-turn dials, relative plate parallax and take-wide gaze remain
unavailable in direction; do not promise them in plan bars.

### Record a depth-only Parts change

This route requires the signed Parts depth-receipt producer and the Create
reader for `change: "depth"` in `rig-parts-replacement/1`. The producer refuses
a source with `cut_material_sources.json` as `DEPTH_RECORD_MANIFEST_BOUND`.
For the contracts, see [Parts #1642](https://github.com/rig-c/parts/issues/1642)
and [Create #1282](https://github.com/rig-c/create/issues/1282).

From the project root, compute the digest of the directory bound by
`current.parts`. The canonical directory is `outputs/parts/rig`. For an adopted
set, use the directory of the single `parts.json` in the retained Parts
inventory. Use the installed Parts package's source digest, which includes any
existing replacement receipts.

```sh
parts=outputs/parts/rig
bundle=specs/rig/depth-apply-01
digest=$(bun -e 'import { replacementTreeDigest } from "@rig-c/parts/replace-parts"; console.log(replacementTreeDigest(process.argv[1]))' -- "$parts") &&
  rig-parts depth-apply --parts "$parts" --manifest inference/manifest.json \
    --config specs/rig/depth.json --rig-config specs/rig/config.json \
    --source-sha256 "$digest" --out "$bundle"
```

Use a fresh bundle path for each run. The signed output puts the verified
Parts tree in `<dir>/set`, with `config.json` and `depth-report.json` beside
it. Keep the generated config at its original bundle path because `depth-apply`
rebases its relative references against that directory. Preserve the previous
bound config bytes. Keep the prepare manifest, each `<map.binding.json>`
(`rig-parts-depth-map-binding/1`) and the depth report in tracked project paths.
Historical `versions[].registration.depth` retains its producer evidence
read-only.

Create requires `--from` to be an immediate child of `outputs/`, with the
Parts manifest under `rig/` and the integrity report under `check/`. After
successful depth application, confirm `set/parts.json` exists and move the
whole set into a fresh `outputs/parts.next/rig`. If the topology differs, stop
and verify the producer contract. Keep both sidecars at the bundle path. Read
the active `.parts-replacements/<source_sha256>.json` receipt from
`parts.json`'s `replacement_record` pointer so the writer gets the new receipt
even when the set has earlier receipts.

```sh
stage=outputs/parts.next
test -f "$bundle/set/parts.json" &&
  mkdir "$stage" &&
  mv "$bundle/set" "$stage/rig" &&
  rig-parts check-parts --parts "$stage/rig" --out "$stage/check" &&
  receipt=$(bun -e 'const { replacement_record } = await Bun.file(process.argv[1]).json(); if (typeof replacement_record !== "string" || !replacement_record) throw new Error("missing replacement_record"); console.log(replacement_record)' -- "$stage/rig/parts.json") &&
  rig-create record parts --from "$stage" --replacement-record "$stage/rig/$receipt"
```

After `record parts`, follow `next` and build the rig from the newly recorded
`outputs/parts/rig`. Rig replay can select the previous bound config or a
recorded amendment. If the offered move does not name the generated config,
run `rig-parts rig` explicitly with `--config "$bundle/config.json"`,
`--parts outputs/parts/rig` and a fresh `--out outputs/rig.next`. Run
`rig-parts check` with the applicable check arguments against that rig and
Parts set, with `--out outputs/rig.next/check`. Record the checked rig with
`rig-create record rig --from outputs/rig.next --config "$bundle/config.json"`.
The rig writer binds `depth_sheets.json` in `current.rig.files` and the config
and declared run inputs in `current.rig.built_from` by SHA-256. Follow `next`
again for any stale motion and direction outputs. Existing carry rules govern
the answers that remain in effect.

## Bars have reading commands

When drafting a bar, name the command, its inputs and the output that
contains each reading. Verify the command and flags against the installed
CLI's `--help`. Write the command beside the clause in the plan's `bar`
text. If the reading is unavailable, leave its status open and explain why.

For example, for a compiled synthetic eight-second `idle` candidate in
`derived/rig/`, these are two draft clauses, each with its reading command.
Run the reading on the candidate and its named animation before marking the work done.

- A warm idle loop has a frame series and bone geometry available for review.
  Run `node_modules/.bin/rigc render --candidate derived/rig --animation idle --fps 24 --geometry --preroll 3 --out derived/warm`.
  Read the recorded loop's frames and `geometry.json` in the reported set
  directory. This provides the review inputs for one warm loop.
- At 4 seconds the setup's named chain tips are visible for a pose review.
  Run `node_modules/.bin/rigc inspect --candidate derived/rig --animation idle --at 4 --fps 24 --show art,bones --out derived/idle-at-4.png`.
  Read the image and its companion legend's bone origins and tips. A pose
  review is read by eye, with its verdict written beside the image.

### Appearance belongs to a person's review

An appearance item that needs the whole piece before it can be judged is not
an intermediate step bar: perceived jiggle size, perceived motion and "looks
right in the loop" belong in the plan as items for a later **person's review**.
Show the recorded rig or take in Review at the corresponding handoff.
Attach the step's measured readings as context; keep the step bar about those
readings, rather than stopping mid-step for an appearance verdict.

No agent can watch a loop: an image reader shows one frame. A call that needs
a moving image ("seen at 1x in the loop") therefore goes to a person's review
by design, never to an agent's step. Reading a frame series or measuring bone
positions does not supply that person's appearance verdict. A numeric reading
beside an appearance phrase does not turn the appearance call into a step bar.

`interview --check` warns with `STEP_APPEARANCE_REVIEW` when a step bar contains
one of the [documented phrases](CHECKS.md#appearance-bar-wording) without a
numeric reading. This wording heuristic is a WARN, never a refusal: it can
miss a paraphrase or flag a quotation, and cannot decide whether a motion
looks right. Its absence is no approval of an appearance bar.

### Warm loops and multi-period twins

Today's `rigc render --preroll <n>` walks whole loops of a looping track before
recording one loop, carrying physics across each wrap. The help says `n` is a
whole number of 1 or more. It lists refusals for a walk past what a step list
holds, a skeleton with no animation or no physics constraint, a set of 0
frames, and `--environment` or `--parallax` beside it. `check` refuses that
frame set as a reference. It supplies one warm recorded loop, with the preroll
recorded in its metadata.

To read an environment schedule or each successive boundary, make a
**measurement twin** with one animation several source periods long, then
render it once with `--geometry` and, if needed, `--environment schedule.json`.
The schedule uses the twin's time range. This keeps physics running through
internal period boundaries without asking `inspect --at` or an environment
schedule to read beyond a source animation's duration. `inspect --at` still
uses the animation's `--fps` frame grid.

Keep the source unchanged. Record the source, twin, period, number of periods,
frame rate, poser, grid and every track difference with the evidence. A blink
keyed once is **not repeated** in later periods. The twin therefore cannot
prove those periods have the source's repeated blink. Name any other one-shot
track and its difference too. A multi-period render is measurement evidence
only for the behaviour it actually reproduces.

### Post bars on a looping idle

Draft the loop-seam bar with these three clauses before building the take.

1. Compare the whole-figure changed-pixel count across a boundary with physics
   on against physics off **at that same boundary**. Breath can have its
   fastest phase at the wrap, so its in-loop maximum excludes the very step
   being judged.
2. Name every background used for that count, for example white `#ffffff` and
   sentinel magenta `#ff00ff`, with the same pixel grid, frame rate, boundary
   times and counting definition for the on/off pair.
3. Keep the physics reading for each named chain tip. Its boundary jump must
   be no larger than that tip's own largest in-loop frame-to-frame step.
   Compare distances in the same world units and at the same frame rate.

Today's `rigc render --help` offers `--physics off` to suppress physics
constraints; pass `--viewport-from <on-render>` on the `--physics off` render:

```sh
node_modules/.bin/rigc render --candidate <build-dir> --animation idle --fps 24 --out derived/physics-on
node_modules/.bin/rigc render --candidate <build-dir> --animation idle --fps 24 --physics off --viewport-from derived/physics-on --out derived/physics-off
```

Without `--viewport-from`, the on and off renders get different fitted boxes and
cannot be compared pixel for pixel. `rigc render --help` still offers no
whole-figure boundary changed-pixel counter (`--loop-seam` measures one
render's wrap and `--boundary-from` reads outline distance), so a bar that
requires that count without a declared reading command remains a **STOP before
sign-off** until a tool supplies it. Rendering frames is only an input to
counting them. Do not give the user an executable-looking command for a
measurement tool that does not exist.

The filled example adds only the chain-tip clause that can be read from
`render --geometry`, with its reduction stated beside the command. It omits
the unavailable whole-figure comparison. A project requiring all three clauses
must resolve the missing reading before recording a passing post build.

## Provenance: every config section cites its guide

Each section of the config the agent writes cites the guide sentence or the
delegation it rests on. A section with no basis is a value the agent invented,
which is what the interview exists to stop. The citation lives in `project.json`
beside the version built from that config — `versions[].provenance` — not inside
the config, because the config lives with the build in `derived/` and is not
kept:

```json
"provenance": {
  "config": { "path": "derived/v1/config.json", "sha256": "…" },
  "sections": {
    "assemble": [
      { "entry": "plan[bust]", "guide": "assemble", "quote": "Cut the bust, not the waist." },
      { "entry": "plan[*] order", "guide": "assemble", "delegated": true }
    ],
    "constraints": [
      { "entry": "bust_physics", "guide": "constraints", "quote": "the bust jiggles" },
      { "entry": "hem_*", "guide": "constraints", "quote": "The hem moves in the wind down to the knee" }
    ]
  }
}
```

- `sections` is keyed by config section name; `entry` names the item in the
  section (a part, bone, constraint or track, with `*` for a rule that covers
  several); `guide` is the answer id it rests on (a waypoint, framing or post
  item id); `quote` is the exact fragment of the stored sentence it follows;
  `delegated: true` points at the delegation or `agent_decision` instead.
- An entry with no citation is a decision nobody gave. It is either cited (by
  finding the sentence, or asking for one) or removed before the version is
  shown. `interview --check` refuses, by section name, a section with no
  citation and a citation that does not resolve — a `guide` that is no answer,
  a `quote` found in none of that answer's stored sentences, a `delegated: true`
  on an answer the user did not hand over
  ([CHECKS.md § Provenance](CHECKS.md#provenance)).
- A bounce's `on_items` names the waypoint, and the provenance says which
  sentence or delegation the bounced entry came from.

## Polish feedback

Use Review comments and chat for current work. The following describes how retained numbered verdicts record feedback.

What the user says after seeing a version is stored verbatim in that version's
`verdicts[]`, with `review` (`rig-review` or `direction-review`) and
`on_items[]`. Each item names the answer it touches (a waypoint id, a framing id
or a post item id) and `answer_was`:

- `user` — the version did not follow a sentence the user gave: an agent error,
  fixed in the next version.
- `delegated` — the agent's own decision, on an item the user handed over: a
  delegated cost, not an agent error. The user may now answer it themselves
  (the new sentence replaces the delegation, which moves to `history[]`).
- `not-asked` — the feedback names something no guide covered. It becomes a new
  sentence in that waypoint's guide (`guide.additions[]`), quoted from the
  feedback with its date and marked `"source": "polish feedback, v<N>"`, before
  the next version is built.
  It is never fixed silently, so the same feedback is not needed twice: the next
  version's provenance must be able to cite it.

The next version's `answers_feedback` lists the verdicts it answers (version
number and verdict index), and its `changed` says what changed. Feedback on the
rig given at the direction review goes back to the rig waypoints and makes a
new rig version, which needs a new first review.

### Recording a verdict

Historical numbered verdicts. Use current publication comments and owner chat for new work.

`rig-create review` and `rig-create parts-review` are retired (`NUMBERED_WRITER_REMOVED`, exit 2).
`check` continues to validate stored `versions[v<N>].verdicts[]` and `review_acts[]`
receipts recorded by earlier releases (`rig-review` on a `rig` version,
`direction-review` on a `post` version; rig feedback given at direction review
was recorded on the post version shown and named the rig waypoints in its items).

In stored verdicts, `answer_was` comes from the record wherever the record decides it:

| The item's current answer | `answer_was` when not named | Also allowed |
| --- | --- | --- |
| a delegation | `delegated` | — |
| a user sentence | `user` | `not-asked` — the feedback names something the sentence did not cover, which only the reader can tell |
| a user sentence that left part open (`agent_decision` beside it) | none: name it | `user`, `delegated`, `not-asked` |
| not applicable, or no answer | refused: ask the question first | — |

A stored `not-asked` item holds its quoted sentence in that answer's
`additions[]` (`by`, `at`, `verbatim`, `value` and `source: "polish feedback, v<N>"`,
or `review_act` with a `review_acts[i].feedback_route` entry recording `by: "agent"`,
the waypoint `item`, zero-based `comment_index`, `verbatim` and `at`). The
original sentence is not edited, and steps resting on the guide may run again
without a new signature (#981).

To update a waypoint or post answer on the current path, register a fresh option
set with `interview-options`, relay the owner's pick with `interview-answer --owner-chat`,
then follow `rig-create next` for the affected outputs. If the owner gives a
signoff in chat, relay it directly with `rig-create signoff`.

An item id in a stored verdict that is no framing, waypoint or post item is refused
(`FEEDBACK_ITEM_UNKNOWN`). A verdict never moved `stage` and wrote no sign-off:
a stage moves only on a sign-off ([PROJECT.md § Stages](PROJECT.md#stages)).

`interview --check` refuses a bounced version that a later version (or current
direction rebuild) does not answer, an `answers_feedback` ref that points at no
earlier verdict, and a `not-asked` item whose sentence is not in the guide; and
it counts every bounce by cause, so a bounce on a delegated item reads as the
user's chosen cost ([CHECKS.md § Polish feedback](CHECKS.md#polish-feedback)).

## Checking the interview

```
rig-create interview --check [<project dir>] [--json]
```

Before any rigging, and after any change to the record, the check reads
`project.json` and refuses by name everything still open: a waypoint the plan
passes with neither a guide nor a delegation, a delegated item the agent has not
decided while the plan is signed, a plan step resting on no answer, a stage
moved without its sign-off, a `@rig-c/parts` section the waypoint table does not
place. It reports every refusal, not the first; exit `0` means the record is
complete for its stage. The codes, what fires each and how to clear it are in
[CHECKS.md](CHECKS.md).

## Questions outside this set

When a plan step needs a decision no prompt reaches, it is asked like the rest:
add a prompt with an `x_` id (`x_wind_direction`) at the waypoint it belongs to,
with `"source": "project"`, and record the user's sentence or delegation in that
waypoint's guide. A step never rests on nothing. An `x_` prompt that comes up on
a second project is a candidate for the standard set.

## A user check names its size floor or stage

When a user asks for a check such as "specks in layers mean re-run", ask for
the smallest island area that counts (in pixels, at the named resolution), or
which stage the check applies at: raw layers, merged layers, or assembled
parts. Record the answer verbatim beside its normalized bar. A raw-layer
speck rule without a floor can reject harmless small islands before merging;
a check intended for assembled parts must say so. Do not invent the floor or
silently apply the check at another stage. This is an interview question,
not an automated check.

## Recording an agent-found bounce

A route rejected by the agent before a review belongs in the waypoint guide's
`history[]`: `{ "at": "<date>", "bounce": { "cause": "agent", "failed":
"<what failed>", "bar": "<the bar it failed>", "replacement": "<what replaced
it>" } }`. Keep all three descriptions non-empty. This does not attribute a
human verdict or alter the user's guide; a replacement requiring a changed
user choice still goes back to that user. See
[PROJECT.md](PROJECT.md#prepared-inputs-and-agent-found-bounces) for the
prepared-input record and the per-entry compatibility date.

## Name every skipped ask

The canonical rig asks are `WAYPOINT_ASKS` in `src/waypoints.ts`, derived from
W1–W6 above. Before finishing a waypoint, compare its guide with every applicable
ask. Say each unanswered question in plain words. If the user delegates it,
name that skipped question back as delegated, record its id in the guide's
`asks` list with `state: "delegated"`, and write the decision beside the guide.
Record answered asks with `state: "user"`. Never treat an answer to the crux as
an answer to the remainder, or silently turn silence into delegation. The user
still sees plain questions, not internal ids. `agent_decision.covers` remains
free text; per-ask coverage is a separate list (PROJECT.md § Per-ask guide coverage).

### Projection and ground at assemble

Ask projection on every new assemble interview. Core keeps the part mask as
its boundary. Visible follows the painting rim and can take backdrop pixels.
Record the `projection` ask in the guide's `asks`, with `value.project` set to
`core` or `visible` for a user answer. A delegated choice goes in
`agent_decision.value.project`, with the existing reasoning and `covers` rules.

Only visible asks `ground`. Plain preserves the existing rim projection.
Busy limits backdrop pickup around thin parts. The author answers `plain` or
`busy`, recorded as `value.ground` for a user answer or
`agent_decision.value.ground` for a decided delegation. Keep the user's words
and time with the guide. For example, a user guide can contain
`"value": {"project": "visible", "ground": "busy"}` and
`"asks": [{"id": "projection", "state": "user"}, {"id": "ground", "state": "user"}]`
beside its other asks.

The agent writes these answers as `assemble.project` and, for visible,
`assemble.ground` in the project config. Create checks decided values against
the current and retained configs (see [CHECKS.md](CHECKS.md#waypoint-asks)).
Parts' `ASSEMBLE_GROUND_PLAIN` WARN reports a plain-declared border that is not
mostly one colour. A busy ground and a figure crossing the border can both
cause it, so keep the warning for the author to judge. A measured interview
proposal awaits parts#1023's public CLI reading.

Guides predating `PROJECTION_ASKS_SINCE` (2026-11-06T00:00:00Z) retain the old
contract and receive `GUIDE_ASKS_LEGACY` when a new applicable ask is absent.
Core does not require a ground answer.


<a id="rigging-questions-follow-the-approved-parts"></a>

## Rigging questions use the recorded parts

Use the registered parts and structure snapshot to plan bones, deformation,
constraints in `rigging`. Later rigging guides can be
silent during source planning. Existing sentence answers and older signed
parts contexts remain historical evidence.

## Per-ask choices (interview@2)

Use this format for the current `post_composition` choice and when reading or
completing already registered individual choices. For `post_composition`, start
with the [current worked option set](../templates/example-current/evidence/interview/post_composition.json).

New projects explicitly adopt `interview.order.spec: "rig-create/stage-order@2"`,
with `adopted_at` for the split order and `choices_adopted_at` for choices.
`stage-order@1` keeps the split order and sentence answers; no date opts a
project in. `interview-options --adopt [dir]` upgrades an existing @1 project,
preserving its original adoption date and all answers. Earlier current answers
warn `CHOICE_ANSWERS_LEGACY` until actually revised. `CHOICE_ANSWERS_SINCE`
labels legacy warnings only. New answers from the explicit adoption require
choices. Signoffs, verdicts, checkpoints and mechanical n/a remain unchanged.

On a legacy-order project at `post-interview`, the same `interview-options --adopt`
command adopts only post choices, recording `interview.post.choices_adopted_at`.
It preserves the stage order, earlier answers and signatures. Only `camera_depth`,
`post_timing` and `post_composition` can use this adoption; framing and waypoint
choices still require explicit split-order adoption. Repeating adoption preserves
its original date. Post picks and approval use the owner-chat relay (`--owner-chat`);
historical stored Review receipts remain validated by `check`.

Every newly asked framing question, waypoint and post item uses a retained
option set. **Each applicable ask gets its own pick.** A waypoint is never a
single bundle hiding several decisions. A framing/post item is a one-ask set
whose ask id is its question id. A waypoint uses exactly its applicable
`WAYPOINT_ASKS` in table order. Motion's game-state asks depend on rig_type;
assemble includes ground if any offered projection is visible. Sets offering
both core and visible must make the ground combinations explicit. Other and
auto are required entries in the file format (`next` hides `auto` when listing
`post_composition` options for the owner). If the owner delegates `post_composition`
in chat, relay `--pick post_composition=<auto-option-id>` with `--owner-chat`;
`interview-answer` resolves it to the set's `recommended` option at record time
and sets `owner_delegated: true` on the answer (refusing with
`POST_DELEGATION_NO_RECOMMENDED` when the set has no `recommended` option).
`interview-decision` on post questions and an auto pick on retained
`camera_depth` or `post_timing` questions refuse with
`POST_OWNER_CHOICE_REQUIRED`. Each ask has at least two value options and
exactly one recommended value option with a nonempty reason.

The agent writes a retained file, for example `evidence/interview/motion-001.json`:

```json
{
  "schema": "rig-create/interview-options@1",
  "id": "motion-001",
  "question": "motion",
  "stage": "rigging-interview",
  "drafted_by": "agent",
  "drafted_at": "2026-11-11T11:01:00Z",
  "context": { "kind": "parts", "accepted_parts": {}, "structure": {}, "draft_id": "example", "parts": {} },
  "asks": [
    { "id": "tracks", "prompt": "Which moves?", "options": [
      { "id": "breath", "kind": "value", "label": "Breath", "effect": "Only the torso breathes.", "fragment": [{"motion":"breath"}], "recommended": true, "reason": "Keeps the approved rigid accessories still." },
      { "id": "still", "kind": "value", "label": "Still", "effect": "No track is added.", "fragment": [], "recommended": false },
      { "id": "other", "kind": "other", "label": "Other", "effect": "Describe this decision.", "recommended": false },
      { "id": "auto", "kind": "auto", "label": "Let the agent decide", "effect": "The agent records its decision before approval.", "recommended": false }
    ] }
  ],
  "assembly": { "rule": "concat" },
  "constraints": [{"asks":["tracks","blink"],"allowed":[["breath","yes"],["still","no"]]}]
}
```

The sketch omits the remaining motion asks and context bindings; it is not a
valid filled record. For the legacy numbered workflow, use the writer-generated
[consumer fixture](../templates/example-interview-choice.json) and raw
[option snapshots](../templates/example-interview-options/). The
[numbered `post_composition` snapshot](../templates/example-interview-options/example-post-composition.json)
uses the legacy `rig` context with `rig_version`.
The full file is the snapshot as shown. Identity is `(raw file sha, ask id,
option id)`; ids are unique within each ask. A redraft uses a new set id and
file; never overwrite an already bound file. Hash raw UTF-8 bytes, not a
canonical reserialization. Label/effect/note/Other strings retain all newlines,
Unicode and trailing whitespace without normalizing or translating them.

Context is a projection of existing recorded identities, never a new producer
measurement:

- `inputs`: `{kind:"inputs", files:[{path,sha256}]}` binds the declared source
  inputs available before parts. From `INTERVIEW_PAINTING_FIRST_SINCE`, list
  the declared painting first when available, then the other inputs in
  `project.json` order. Earlier drafts use `project.json` order. It never
  claims future parts were shown.
- `parts`: `{kind:"parts", accepted_parts:{signoff_at,evidence}, structure,
  draft_id, parts:{path,files:[{path,sha256}]}}` binds the live parts-review,
  retained structure snapshot and full recorded draft input inventory,
  including parts.json and every image. Inventory file paths are project-relative.
- `rig`: `{kind:"rig", rig_version, signoff_at, config:{path,sha256,bytes}, parts}`
  binds the accepted rig, its rig-review signoff, retained provenance config
  and the parts inventory from its build-time approval. Post asks wait for it.
  Copy the recorded config binding as-is. Older bindings may omit the byte count.
- `scene`: `{kind:"scene", scene:{n,path,sha256}}` replaces the rig kind for a
  post set while the latest scene is current on the latest live accepted rig
  ([PROJECT.md, "Scene option context"](PROJECT.md#scene-option-context)).

Draft time and selection time must both see that context live. New selection
or decision after changed files, approval or structure, or a relevant historical reopen
or amendment, refuses
`INTERVIEW_OPTIONS_STALE`; redraft first. An old answer is checked against the
context live when it was given, so later approvals do not rewrite history.
Later appended source inputs do not change which immutable inputs an earlier
person saw; a fresh writer checks the current complete source identity.
Ignored draft bytes may be unavailable on a historical clone, retaining the
existing `DRAFT_RIG_UNAVAILABLE` warning. Fresh registration/selection/decision
requires the actual viewed bytes present. Retained option, structure, source
and config bytes remain mandatory. Paths stay within the project, with literal
segments, no symlink traversal, regular files and no ignored option storage.

`assembly.rule` is a closed enum:

- `single` is allowed only for a one-ask set; its contribution is the value as
  is, including scalar `rig_type` and reference strings.
- `concat` concatenates array fragments in asks order.
- `merge` shallow-merges object fragments in asks order, refusing a key collision.

No semantic inference, coercion or silent adjustment occurs. Optional
`constraints` name distinct asks and allowed tuples of their value-option ids.
An Other or auto fragment on a constrained ask resolves to the **unique** value
option with a deep-equal fragment. Zero or several matches, or a tuple not in
allowed, refuses `INTERVIEW_CHOICE_CONSTRAINT`: redraft the set to offer that
option. Thus a novel Other value on a constrained ask requires a redraft.
Unresolved auto/Other constraints wait until their contributions land.

The writer extends the existing answer union with:

```json
{
  "choice": {
    "spec": "rig-create/interview-choice@1",
    "set": {"path":"evidence/interview/motion-001.json","sha256":"<raw sha>"},
    "picks": [{"ask":"tracks","option_id":"breath","shown":{"label":"Breath","effect":"Only the torso breathes."}}],
    "note": "Keep it subtle."
  }
}
```

Picks are exactly one per ask, in set order. `shown` is copied exactly from the
retained option. Other adds `other_text` and optionally `other_fragment`.
`verbatim` is deterministic: each pick contributes label LF effect (LF
other_text for Other); join picks with a blank line, then LF note if present,
even for an explicitly empty note. New relayed `post_composition` picks keep the
exact `owner_words` in `verbatim`, and retain the displayed text in `shown`.
The writer copies the tool's option registration time into
`choice.registered_at` when it records the pick. An explicit recommendation
pick records an owner choice.
`value` is the assembly of user contributions; `asks[].state` is `user`,
`delegated`, or `other-pending`. If any Other lacks a fragment, **value is null**,
not an inferred value. Approval of that question refuses
`INTERVIEW_CHOICE_REQUIRED` until a new set offers a tailored value option
quoting the pending words with source/date and the person explicitly picks it.
The old answer moves intact to history. The CLI can accept a person's explicit
Other fragment directly.

All-auto is `delegated:true` with no user value; mixed picks are
`delegated:false` and retain their user value. Before a decision exists,
`agent_decision:{covers:"<auto ids joined with comma>"}` names the pending
remainder. The agent then writes `by`, `at`, `reasoning`, exact `covers`,
`fragments:[{ask,fragment}]` for exactly the auto asks in order, and `value`
as the assembly of those fragments. User fragments and agent fragments are
also checked together for merge collisions and constraints. Existing approval
and execution deadlines for undecided delegation remain in force.

In adopted projects prior words become a **tailored value option**, whose label
quotes the earlier answer verbatim and whose effect names its original source
and date. The human still explicitly picks. It is recommended only with an
agent reason. Never turn old words into a fabricated click or silently select
a recommendation. Unadopted projects keep the earlier derived-answer rules.

| Answer field | Writer and meaning |
| --- | --- |
| `owner_delegated` | Set to `true` by `interview-answer post_composition` when the owner delegates (`--pick post_composition=<auto-option-id>` with `--owner-chat --said-at --relayed-by`; without owner-chat evidence the writer refuses `POST_OWNER_CHOICE_REQUIRED`). The writer resolves `choice.picks[0]`, `asks` and `value` to the set's recommended value option (`delegated` stays `false`). It stores the option's reason in `choice.delegation_reason` and the owner's words in `verbatim`. `check` accepts `owner_delegated` only as `true` on `post_composition` together with relayed owner-chat fields (`owner_words`, `said_at`, `relayed_by`) and a concrete `option_id` equal to the retained set's `recommended` option id. Omitted on direct picks. |
| `refusal_baseline` | The answer writer records the pre-pending refusal multiset as `{code, path, count}[]` when auto or unresolved Other is selected. Entries have nonempty strings and positive integer counts. The record is retained when decided and in history. Each new pending answer gets a fresh baseline. Older pending answers without it keep the strict current-state comparison. |

### Public writers and review ingestion

```
rig-create interview-options <question> [dir] --file evidence/interview/<id>.json
rig-create interview-answer <question> [dir] --set <path> --sha256 <shown sha> --by <human> --pick <ask>=<option>... [--owner-chat <words file> --said-at <ISO date> --relayed-by <operator>]
rig-create interview-decision <question> [dir] --by <agent> --reasoning-file <file> --fragment <ask>=<JSON file>...
```

Registration reads an already retained authored file and records its binding
as `pending_options`; it never rewrites the option file. Answer flags include
repeatable `--other <ask>=<text file>` and optional
`--other-fragment <ask>=<JSON file>`, plus `--note-file` and `--source`.
For questions that support delegation, the decision writer supplies exactly
the auto fragments. Reserved post choices use the owner chat relay above.
To correct a recorded
answer at a later stage, register a fresh option set and record the owner’s
selection with `interview-answer`. The stage stays in place. Check reports the
signoffs whose answer hashes are stale, and `next` offers the corresponding
re-sign commands for retained historical signatures. Collection members write local overrides and retain the
inherited source answers as historical evidence.

In current work, read the choices to the owner in chat and record their answer with `interview-answer --owner-chat`. Retain the exact option IDs and the shown hash. Historical option-set publications may still be opened view-only.

`interview-answer --from-review` and `--batch` are retired and refuse with
`SIGNOFF_FROM_REVIEW_REMOVED` (exit 2) before reading or writing `project.json`;
`job acts` marks finalized `interview-picks` acts unavailable with the same code
and the `--owner-chat` replacement command. `check` continues to validate
historical `interview-picks` receipts already recorded in `project.json.review_acts`
(including `rig-review/act@2`, `act@4` and `act@6` comment routes). The removed
`--picks-file` flag refuses `INTERVIEW_PICKS_FILE_REMOVED` (exit 2) and points
to the `--owner-chat` route. Earlier file-route answers remain valid records. Synthetic
generators retain historical wire fixtures while constructing answers through
the public flag writer. Flags use the writer's clock.

Writers use the check's choice validators before writing. A partial interview
may keep unrelated existing refusals, but a writer cannot introduce a new
one. When ending the same pending auto transition, the decision writer permits each code/path up to the larger count in `refusal_baseline` and the current record, while refusing findings absent from both and refusing any excess count. A refused project write leaves its bytes identical; retained authored
files are never rewritten. Regenerate the choice wire examples with
`scripts/generate-example-choices.ts <fresh scratch> [--check]`. The full
current example reproduces through `generate-example-current.ts` and checks
with zero refusals and warnings.

### Wind in composition options

Keep wind in the existing `post_composition` question. When `rig-create next`
lists physics-only clips, it gives each clip's name, period and constraint
count. Say whether each clip plays in each composition option. Declare every
clip under `value.compose.character.with_idle` (the option's
`fragment.compose.character.with_idle` for a single-ask set). Each entry is
`false` to leave that clip off or the exact repeat count supplied by Parts to
play it. The map keys must match the clips on the recorded rig.

Offer a playing option when Parts can compose it. If every offered value
leaves a clip off, run `candidate open` on the attempted playing option.
When Parts reports no exact pair within its search limit or refuses to play
the clip at the chosen scale, Create retains the exact scene and the Parts
`compose-refusal.json` report under `evidence/wind/`. Copy the printed `{scene, compose}` binding
under that clip's key in the off option's
`fragment.compose.character.with_idle_refused`. Keep both evidence files.
Without a matching binding for the current rig, `interview-options` refuses
`COMPOSE_WIND_DEFAULTED`. A tiling option's `reason` must state the take
length from `value.compose.idle.duration`, for example “한 바퀴가 30초예요.”
The composition pick supplies the take length for a tiled take. If a
replacement rig changes the source period, use Parts to check which
compositions fit it, then preview their whole take lengths before asking for
the new pick.
Use the [Parts copy rules](PROJECT.md#physics-clips-in-current-direction)
to build each composition and its preview.

For an accepted take with undeclared physics-only clips, follow the rebuild
commands printed by `next` or `interview --check` alongside
`DIRECTION_PHYSICS_CLIP_UNDECLARED`. Register fresh composition options and
relay the owner's new pick through `interview-answer --owner-chat`. The new
pick clears the warning.

### Composition options with a keyed camera

Put `camera_scene: {path, sha256}` inside `value.compose` (the option's
`fragment.compose` for a single-ask set). Use each option's own retained,
project-relative Parts `spine-parts-scene/1` input. A set may include options
with and without a keyed camera. Keep the camera keys in the scene file.

Use the bound scene's `animations.idle.duration` for a keyed option. A
fixed option takes its duration from `fragment.compose.idle.duration`, then
the common idle track end, then the recorded rig model's idle duration.
Show that camera mode and exact duration alongside the option text in chat.
New candidate titles show the same details from the verified candidate take.
Registration preserves the original option file and its raw hash.

The scene can live at the project root or under a retained folder such as
`specs/direction/`. In the Parts scene, write `characters[].build` and
`plates[].image` relative to that file. Option plate paths stay relative to the
project root. For example, a registered `inputs/backdrop.png` becomes
`../../inputs/backdrop.png` inside `specs/direction/compose-scene.json`.

After relaying the pick, run `scene write --from-composition` as shown by
`next`. For keyed cameras it binds the exact scene bytes shown with the
option. For fixed cameras it copies the selected wind declarations and
placement into the derived Parts scene. For hand-written specs, use
`scene write --compose-scene` with the retained file.

## Optional intake choice in parts

Recording a preflight with `intake-report` offers a new optional ask,
`intake_suitability`, in **parts**, bound to the recorded report's raw sha256.
It is not asked in the source interview: it needs a full run and cannot save
the first full run. The record lives at `intake.choice`, outside required
framing/waypoints and every completeness or approval deadline. A HIT with
no resolved choice for that report raises `INTAKE_CHOICE_PENDING`; a no-risk
report raises no choice warning. Neither is an approval refusal.

Use `interview-options intake_suitability <dir> --file <retained-set>` to
retain a `rig-create/interview-options@1` set with `stage: "parts"`,
`question: "intake_suitability"`, one ask of that id and `assembly.rule:
"single"`. Its context is `{ kind: "intake", report_id: <id>, report:
<the entry's complete report binding> }`. The ordinary per-ask rules apply:
two value options (for example scalar `proceed` and `choose-another`), one
explicitly explained recommendation that is never preselected, Other and
auto. Choose with `interview-answer`; only explicit auto may be completed
with `interview-decision`. Other text and note are retained verbatim through
the existing writer, together with the exact labels/effects shown. Do not
substitute an agent summary for the person's words.

Pending auto, decided auto, Other with a fragment and Other pending stay
explicit and optional. A delegated decision is not a person's proceed pick.
Choosing another records intent; it never changes inputs automatically or
screens a corpus reproduction away. A new report needs a fresh shown set
and explicit choice; the old choice and set remain history. Choices are
local, never inherited from a collection. They may be recorded only in
parts, but later signatures do not make a pending optional choice invalid.

### Relayed owner chat

When the project has no bound live job holding an unresolved finalized act,
interview questions use `interview-answer --owner-chat <words file>
--said-at <ISO date> --relayed-by <operator> --by <owner>` alongside the
existing `--set`, `--sha256` and explicit `--pick` flags. Shared context images
and option images shown in Review do not change this route: Review displays the
images for looking and commenting while the question is asked in chat. The
writer retains generated pick text in `verbatim`, exact UTF-8 chat in
`owner_words`, the owner's original `said_at`, the relay's `relayed_by`, and
source `owner chat, relayed`. `at` remains the write time; no review act id is
created. Empty or whitespace words, missing clocks or relay identity, and agent
owners are refused. The owner's `said_at` must be at or after the retained option
set's `drafted_at`. For stored chronology violations, check refuses an answer stamped
`relay_chronology_checked` and warns for answers written by an earlier release.

When the owner answers a Review publication, cite the job ID from its Review
link and the publication ID reported by `job open --question` with
`--job <id> --publication <id>`. Create matches that publication to the exact
question, set ID, path and SHA-256, including sets published together. It keeps
the citation in `choice.publication` and copies Review's `publishedAt` to
`published_at` when supplied. A cited publication with a clock also bounds
`said_at`. An older publication without a clock uses the option draft time.
Chat-only picks still use the option draft time. Check reads a stored citation
from the project record and the retained option set, with no live Review host.

Stage signoffs use the same flags, retaining the exact words in `verbatim`. On
`current.<kind>`, `signoff parts-review|rig-review|direction-review` binds the
live recorded output by the owner's relayed words. Numbered verdict writers
(`review`, `parts-review`), numbered review-stage signoffs, and `--from-review`
pick/signoff/checkpoint ingestion are retired; `check` continues to validate
already stored receipts in `project.json`.
