# Agent reference

## Before you ask, plan or show

- Use the owner's declared `owner.language` for authored text shown in Review.
  Get the preference from the owner and follow the field list in the agent guide.
- **Projection.** Ask and record it per [CHECKS.md § Projection and ground](https://github.com/rig-c/create/blob/main/docs/CHECKS.md#projection-and-ground).
- **Head turn is a rig decision.** Ask `turn` during rigging. The choices are fixed view
  or head turn with depth. Record the chosen route and reason in the `turn`
  plan step text. Default to per-part depth: parts 2.72.0's `docs/DEPTH.md`
  describes it as better by eye. Run `depth-prepare`, the supplied model,
  then `rig-parts depth-bind --map <numeric-map.json> --input <prepared.png>
  --part <name>` immediately after each inference.
  Reuse a map and its existing receipt only when the prepared `inputSha256`
  is unchanged. Changed input needs new inference and a new map filename;
  never bind an old map to freshly prepared input or overwrite its receipt.
  With the signed producer and reader available, apply depth to the recorded
  Parts set with `depth-apply --source-sha256 <digest> --out <dir>`. Stage the
  emitted `<dir>/set` as `outputs/parts.next/rig`, run `check-parts` into
  `outputs/parts.next/check`, and run `record parts --from
  outputs/parts.next --replacement-record <receipt under outputs/parts.next/rig>`.
  Keep the generated `<dir>/config.json` beside `<dir>/depth-report.json` in
  the original bundle under `specs/rig/` so its relative references still work.
  After recording Parts, read `next`. If its rig move names an older config,
  run the rig and its check explicitly, using the generated config for `rig`
  and `record rig`. Follow `next` for the downstream moves.
  See the digest command, staging checks and tool requirements in
  [INTERVIEW.md § Record a depth-only Parts change](https://github.com/rig-c/create/blob/main/docs/INTERVIEW.md#record-a-depth-only-parts-change).
  The layer alternative requires sheets already retained in the recorded
  assembled parts, bound alongside the existing `config.depth` images:
  `assemble` consumes `config.depth`, so declaring it after the build cannot
  add sheets. Rebuild the parts and their dependents if the sheets change. Existing sheets need no
  model manifest.
- **Camera options.** Post decides fixed framing or camera-box moves. Timed
  head-turn dials, plate parallax and take-wide gaze remain unavailable in direction.
- **Candidate review submits.** If `interview-answer --pick` reports
  `CANDIDATE_REVIEW_SUBMIT_REFUSED`, keep the candidate open and ask the reviewer
  to resend. Retry the pick after the comment finalizes on that candidate.
  To proceed without the refused submission, pass
  `--discard-refused-candidate-submit <reason>` with the pick. The answer's
  `candidate_submit_discards` records each discarded refusal and the reason.
  A refusal first seen during retirement prints a warning after the answer is
  stored and keeps the candidate open. After the reviewer resends and the
  comment finalizes, run `candidate close <dir> --question <id>` to drain it.
  Earlier versions started candidate hosts without the refusal observer.
  Reopen those hosts with this version to enable the guard.
- **Seamless loop on a rig with physics.** A looping take that starts at
  source 0 begins with springs at rest and ends with them moving, so hair and
  ribbons jump at the seam. Map the take onto a source interval that starts
  after whole periods of the clip; ten were enough on the measured rig. The
  number depends on the rig's damping, so compare the first and last frames
  before choosing it.
- **Upscale first** a painting smaller than the rig needs (SOURCE.md, “Upscale first”).
- **The crux is a bar.** Before rigging, name every risk band, count background
  or doubled pixels over every frame and both physics/breath extremes, and
  report the maximum and its frame. Cover every band crossing another bone.
- **Appearance needs a person**, not a step bar: [CHECKS.md § Appearance bar wording](https://github.com/rig-c/create/blob/main/docs/CHECKS.md#appearance-bar-wording).
- **Nothing unnamed.** Add no unnamed motion, chain or physics. Read references
  for what they show; ask about anything more.
- **Re-run first, cut last**, never a polygon in code or config: the rerun ladder in
  SOURCE.md.
- **A full-screen scene is a CG build.** For `rig_type` `fullscreen.*`, each
  checked rig declares the gates in [CHECKS.md § CG gates](https://github.com/rig-c/create/blob/main/docs/CHECKS.md#cg-gates). Refusals are the art's to fix.
- **The bust is meshed** unless the `meshes` guide excludes it with a reason
  ([CHECKS.md § The bust at meshes](https://github.com/rig-c/create/blob/main/docs/CHECKS.md#the-bust-at-meshes)).
- **Overlaps.** A piece over a part with its own animation (glasses over
  eyelids) holds none of that part's pixels, or the animation shows its copy.
- **Pairs.** Measure left/right symmetry against the painting before calling a
  pair uneven ([CRAFT.md G8](https://github.com/rig-c/create/blob/main/docs/CRAFT.md#for-the-gates-not-the-interview)).
- **Look before the user does**, at native resolution and every crux boundary:
  a whole-figure |composite − painting| map, each component by box/part and
  status (in the painting / fixed / left, why). Use the true part stack; crop on
  white and mid-grey to show light fringes. Check beyond reviewer-chosen boxes.

## Resuming current work with `next`

- **Motion and Direction.** In `motion`, render from the recorded rig with
  `--fps` and the seam flags that `next` prints when
  `specs/motion/loop-seam.json` declares a budget. Record the motion before
  `advance direction`. In `direction`, propose the plan, register the background
  and ask for one `post_composition` choice. Point the Parts scene's
  `characters[0].build` at a separate in-project folder holding the recorded
  `outputs/parts/rig/` tree without run records (`parts.json`, any declared
  `painting_in_rig.png` and `parts/*`), `rig/rig.json`, `rig/motion.json`,
  `rig/images/*` and `check/check.json` (staged by `rig-create scene stage-compose`).
- **Stale producer-backed motion.** Rebuild from the current rig and use the offered
  `rig-create record motion <dir> --from outputs/motion.next` step. The
  motion writer needs no `--config`.
- **Stale direction.** Record the current rig and motion first. Follow
  the direction-specific instructions in `next`: run `rig-create scene stage-compose`,
  refresh the scene and direction specs with `rig-create scene write` and
  `rig-create direction write`, then run `rig-parts compose` with the same Parts
  scene into a fresh `outputs/direction.next`. Finish with
  `rig-create record direction <dir> --from outputs/direction.next --direction specs/direction/direction.json`.
- **After an amendment.** Follow `next` to rebuild and record stale outputs
  in dependency order. Use `step-status` to complete reset steps, including
  steps from earlier stages. The recorded stage stays in place during this
  work. Each redo row points to the amendment that reset the step.
  A hash-clean rig can be handed off from `motion` onward once any rig steps
  reset by an interview-answer amendment are done.

## What to read, and why

1. **Before the interview**: INTERVIEW.md; CRAFT.md (waypoint defaults);
   parts AUTHORING §3, *`config.json`, field by field*;
   [CHECKS.md](https://github.com/rig-c/create/blob/main/docs/CHECKS.md) for the checks at each step.
2. **Before splitting and assembling**: SOURCE.md, split/cut order:
   [bad-split reruns](https://github.com/rig-c/create/blob/main/docs/SOURCE.md#re-run-first),
   [allowed cuts](https://github.com/rig-c/create/blob/main/docs/SOURCE.md#where-a-cut-is-allowed);
   parts AUTHORING *See-through head-run source reading*, *Source before
   scissors* and *Limbs: cut at their joints*.
3. **Before rigging**: [CRAFT.md § For the gates](https://github.com/rig-c/create/blob/main/docs/CRAFT.md#for-the-gates-not-the-interview)
   (G1–G9); core RIGGING and MOTION; parts AUTHORING §7, the producer checks.
4. **Before showing the user**: [LESSONS.md § The self-check](https://github.com/rig-c/create/blob/main/docs/LESSONS.md#the-self-check),
   the [per-frame seam count](https://github.com/rig-c/create/blob/main/docs/LESSONS.md#count-the-seam-bar-over-every-frame),
   [what to show first](https://github.com/rig-c/create/blob/main/docs/LESSONS.md#what-to-show-the-user-first).
