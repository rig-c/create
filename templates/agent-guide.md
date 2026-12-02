# Agent guide

## Start here

Use `rig-create init <dir> --painting <file> --origin <words> --owner-language <tag>`. In an existing project, `rig-create input add <path> --painting --origin <words>`. Keep the source bytes bound in `project.json.painting` unchanged.

Read `project.json` and run `rig-create next` in the project folder. Run it again after each writer or producer. {{RESUME_LINK}}.

### Pause

To stop work, use `rig-create pause --by <who>`. Current-path pauses need no
signature.

## The order, and what you may not do

`interview` → `plan-approved` → `parts` → `parts-review` (parts, by eye) →
`rigging-interview` → `rigging` → `rig-review` → `post-interview` → `post` →
`direction-review` → `accepted`. See {{STAGES_LINK}}.
Follow next for `rig-create advance <stage>` and `rig-create step-status <id> <status> --by agent`.

After each step run `rig-create interview --check`. Fix refusals, read warnings
and check again. Keep producer reports, use record writers and quote exact
owner words with attribution.

## The user's four steps

One plan per step: `rig-create plan propose <step> --file <plan.md> --by agent`
(work, why, exclusions, questions). Tell the owner once in chat and proceed.
Feedback and approval never gate writes.

1. **Parts and meshes (`parts`).** Prepare layers, assemble and check via
   next, then `rig-create record parts --from <dir> --config <file>`. Keep the
   report in evidence for
   `rig-create advance parts-review --parts-check <report> --parts <assembled-dir>`
   ({{PARTS_CHECK_LINK}}). Run `rig-create structure-snapshot` when next asks.
   Use {{RETOUCH_HANDOFF_LINK}} for retouches; keep `assemble.edited_parts` in config.
2. **Rigging interview (`rigging`).** Plan bones, deformation and physics from
   recorded parts and structure; follow next.
3. **Rig and animation (`motion`).** Build and check via next, run
   `rig-create record rig --from <dir> --config <file>`, and check the rig and
   motion against the painting at a fixed view. Share the recorded rig's
   Review link once in chat when moving to direction.
4. **Direction (`direction`).** Ask for one `post_composition` choice in chat
   against the recorded rig. Show each option's camera and exact take length.
   See `templates/example-current` for option sets.
   Offer wind in composition and copy Parts' exact counts and take length.
   For a recorded or adopted rig, set `drafted_at` and copy
   `post_option_context` from `rig-create next` into `context`. Retain the set with
   `rig-create interview-options post_composition --file <set.json>`. Relay the pick with
   `rig-create interview-answer <question> --set <set.json> --sha256 <shown-hash> --pick <ask>=<option> --by <owner> --owner-chat <file> --said-at <ISO> --relayed-by <operator>`.
   Finish next's post-interview work before advancing.
   Register backgrounds with `rig-create input add <path> --origin <words>`.
   For previews, render and `rig-create record motion --from <dir>` as next directs.
   Bind keyed options to their Parts scene with `fragment.compose.camera_scene`.
   `rig-create scene write --compose-scene <file>` and
   `rig-create direction write --file <json>` with the take and choice citations.
   Compose as next directs and run
   `rig-create record direction --from <dir> --direction specs/direction/direction.json [--answers-feedback <ref> | --leaves-feedback <value>]`.
   Answer or leave each open verdict. Use the owner's language for reasons.
   Inspect and check the take. `rig-create advance accepted` needs no approval.
   Resolve open objections first. Relay withdrawals with
   `rig-create feedback withdraw <N>:<K> --by <owner> --owner-chat <file> --said-at <ISO> --relayed-by <operator>`.

**Live Review loop**

Start `rig-create job open --reviewer <id> --role owner --current <parts|rig|direction>`
to show a recorded result for looking and comments (Review refuses verdicts,
signoffs, checkpoints and picks). Reused opens exit. The page updates in place.

`rig-create job acts --json` lists finalized acts; wait with
`rig-create job acts --wait`, then record comment acts with
`rig-create comment --from-review <actId>`. For an
optional signoff in chat, use its relay move from next.

If the host stops, repeat the same open with its reviewer and role, then
run `rig-create job reconcile`. See the [live Review loop](https://github.com/rig-c/create/blob/main/docs/LIVE-REVIEW.md).

## Before you ask, plan or show

- **Owner language.** Use `owner.language` for the plan and its `does`,
  `produces` and `bar` text, plus `asks[].prompt` and each option's `label`,
  `effect` and `reason`. Keep identifiers, producer data and quotes as supplied.
- **Prior words.** Quote reused owner words with their source and date. For
  the composition choice, retain what was shown and record the concrete pick.
- **Readings.** Name the producer command for each measurement. Run the
  readings and inspect the report and the visible result.

See [Before you ask, plan or show](AGENT-REFERENCE.md).

## Where things go

Keep one current output for each of parts, rig, motion and direction under
`outputs/`. When an input or earlier output changes, follow next to rebuild
dependent outputs in order. Recognize `OUTPUT_STALE` and check again after
each replacement. See {{LIFETIME_LINK}}.

## What to read, and why

{{READ_FIRST}}

Read installed docs at the pins in `package.json` and run named remedies; for `CREATE_PIN_MISMATCH` on a numbered project, use Create 1.27.x or adopt, not `packages upgrade`.

{{PACKAGE_DOCS}}

Project docs:

{{CREATE_DOCS}}
