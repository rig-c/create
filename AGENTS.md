# AGENTS.md

This file is for agents that work on or review this repository. What the
package does is in [README.md](README.md), and the refusal catalogue is in
[docs/CHECKS.md](docs/CHECKS.md).

## Standing goal: the four-step user cycle

Read this before choosing work. It ranks every issue in this repository.

1. **The goal.** The user takes a project through four steps: parts and
   meshes (`parts`), the rigging interview (`rigging`), rig and animation
   (`motion`), then `direction` (the agent guide, "The user's four steps").
   The goal is done when a project
   passes all four on the tools alone:
   - every record is written by create's writers, with no hand edit of
     `project.json`;
   - `check` exits 0 at every stage boundary;
   - the project reaches `accepted`. Historical numbered acceptance retains
     its `direction-review` evidence.
2. **create owns the cycle end to end.** create says what the cycle needs
   from parts, review and core. When a project hits a gap in another
   package, file the issue in that package's repository, name the step it
   blocks, and follow it until it lands. Don't work around the gap here.
3. **On the current path no stage waits for an approval; owner words go
   through the relayed chat.** The agent tells the owner each stage's plan
   once in chat and moves on (owner ruling 2026-11-27). Share the recorded
   rig's Review link once in chat at the rig handoff. In `direction`, new
   projects ask only `post_composition`. The option carries the
   camera and take length. Relay the choice in chat without an approval gate.
   Existing `camera_depth` and `post_timing` records retain their validation.
   Interview answers, and a stage signoff when the owner actually said
   something about a stage, relay owner chat through the existing writers
   with
   `--owner-chat <words file> --said-at <ISO date> --relayed-by <operator>`
   and the owner's `--by`. Interview picks still bind the displayed set and
   option ids. A signoff recorded on `current.<kind>` binds the live
   recorded output and quotes the owner's words, when they were said and who
   relayed them; it never gates progression. Use `signoff` directly when the
   owner volunteers a signoff. The numbered verdict and
   stage-review signoff writers (`review`, `parts-review`, and numbered
   `signoff parts-review|rig-review|direction-review`) and Review act signoff,
   checkpoint, and interview-pick ingestion routes are retired; `job open --draft`
   publishes view-only, and on `current.parts` an optional parts-review signoff
   binds the live recorded output by the owner's relayed words. Stored numbered
   verdicts and stored signoffs with verdict or Review act references still
   validate those references at check time.
   Shared context images and option images shown in Review do not remove an
   interview question from this route.
   Typing a pick or signoff into a record without the owner's recorded words,
   or moving a stage by hand, remains a bypass: record a finding and file an
   issue; it never counts as done even when `check` passes.

   Direct owner instructions provide authority. Record the operator,
   reason file and owner's exact words through `plan bar-amend`. It does
   not create or replace a verdict, pick, correction or signature. Older
   checkpoint answers, signatures and withdrawals remain historical evidence. If implementation is difficult or regressive, give grounded
   pushback to the owner through HQ before acting.
4. **Pilot projects exist to exercise the cycle.** A pilot that stalls is a
   measurement of the tools. Fix the tool, not the pilot.
5. **Queue rule.** Every open issue is either on the cycle's path or off it.
   Off-path work waits until the on-path queue is empty, or until the issue
   is moved onto the path with a reason.

## Code Review Rules

Review a pull request against its issue's change list and against the rules
below. Report each finding with a severity, `file:line`, the defect in one
sentence and a concrete failure scenario (input, then the wrong result):

- **P0:** wrong output on a normal path.
- **P1:** wrong output on an edge case a user can reach.
- **P2:** minor issues and hardening.

Leave out style, and hardening for scenarios that cannot occur. A pull
request gets one review. A fix pushed after it is not re-reviewed.

The review comes from the other model family. A pull request written by
Claude gets Codex's automatic review when it opens. A pull request written by
Codex (labelled `by:codex`) gets the Claude tower's review, posted on the pull
request as a comment headed "Claude review (cross-family)". That comment names
the reviewer, what was read (files, at which head) and the verdict, then lists
the findings in the form above. A `by:codex` pull request merges only after
that comment exists. Codex's own review of it does not count.

### Invariants a diff can break

1. **create reads producer reports and never computes them.** It takes what
   parts and review measure from their own reports. It binds a report by the
   sha256 of its bytes and by its spec, and it does not re-run the producer
   to verify it. Code that re-derives a producer's measurement in create is a
   defect, even if its numbers agree.
2. **Every finding has a named code.** A refusal or WARN has a code in
   `SCREAMING_SNAKE_CASE`, and its message names the record path and the
   remedy. Every new code needs a row in [docs/CHECKS.md](docs/CHECKS.md).
   Tests assert on codes, never on message text alone, and never filter a
   new code out of an existing assertion.
3. **Contract dates.** A rule that would refuse records made before it
   existed is dated by a `*_SINCE` constant. The date is the landing day at
   00:00Z, or a later past instant on the landing day when an earlier record
   from that day must stay a WARN; it is never in the future. The signed
   example is anchored at the latest one. Before a PR that adds or moves a SINCE lands, run `check`
   on every live pilot project; a new refusal on a record dated that day is a
   STOP, not a merge. The constant is named in the one CHECKS.md sentence that
   lists all of them, and earlier records get a WARN, not a refusal.
4. **Two pins move independently.** `scripts/source-ci-pins.json` is the dev
   pin: it may move to sibling main SHAs in a PR, at or after the release
   tags of the registry pins. `package.json` and `bun.lock` are the release
   pin and move only to published exact versions, never ranges. The play
   floor is the dependency declared by the release-pinned Review tag.
   Dev-only bumps do not rewrite release templates. Release bumps use this checklist:
   - `src/pins.ts`;
   - `question_set` in `templates/project.json`, `templates/collection.json`
     and `templates/example-current/project.json`;
   - versioned links in `docs/`;
   - the transitive `@rig-c/core`, which matches the version parts pins;
   - the current worked example, regenerated with its producer when the release
     pins change. The numbered split captions stay bound to their frozen source.

   No old release version string remains in current pin declarations.
   Source CI runs typecheck, lint and the full suite with isolated source
   links. Its generated workspace installs with
   `--frozen-lockfile` using `scripts/source-ci.bun.lock`. Regenerate it when
   `scripts/source-ci-pins.json` updates change sibling dependencies, Create's
   `package.json` dependencies change, or the workflow Bun version and its
   matching `@types/bun` override move.
   Every CI job and the
   release path run on that one Bun, lint included; `.bun-version` names the
   same version for local lint. The single
   required check, `source-linked`, verifies exact-name coverage
   and child resolution across all six source shards. Registry `check`
   runs on main pushes, manual dispatches and PRs labelled `release` (the
   explicit Create release trigger), so a PR that breaks consumer-entry
   generation is caught on main, not on the PR.
5. **The filled example checks at 0 refusals and 0 warnings.**
   - Producer bytes under `templates/example-*` are generated by the scripts
     in `scripts/`, each with a `--check` mode that reproduces them; they are
     never written by hand ([Generator and fixture checks](#generator-and-fixture-checks)).
   - JSON templates are edited in place; a whole-file reserialization is a
     defect.
   - The frozen numbered fixtures (`templates/example-numbered/`,
     `templates/example-chain/` and `templates/example-remesh/`) have no
     writers: they are verified by SHA-256 and never regenerated.
   - The 0-warnings rule applies to `templates/example-current/`; the frozen
     numbered fixtures check at 0 refusals and only WARN `CREATE_PIN_MISMATCH`
     when running Create 2.x.
   - The init writer records `generator_provenance` for the generated worked
     example to identify the generator and bind its registered painting digest;
     ordinary projects have no such record.
6. **Writers refuse before they write.** A command that records into
   `project.json` validates with the same function the check uses, and a
   refused write leaves the file byte-identical.
7. **The agent guide stays under 10,000 bytes as rendered**
   (`renderAgentGuide()`, `tests/agent-guide.test.ts`).
8. **This repository is public.** Code, tests, docs and commit messages
   contain no private project, painting or character names and no local
   paths. Fixtures are synthetic, and a real project is "a pilot" or "a
   consumer project".

## CI test shards

Both workflows assign whole test files to six shards using
[`scripts/ci-shards.ts`](scripts/ci-shards.ts). The source weights in
[`scripts/ci-shard-timings.json`](scripts/ci-shard-timings.json) sum the Bun
test durations for each of the 251 files from source run `47289601254`
(attempt 1, merge checkout `6f731293`), excluding nested test subprocesses.
The run ended in failure and supplies timing observations. The planner also
charges source shard 1 the 51 seconds measured there for typecheck and lint.

The registry workflow skipped that PR head, so the 248 measured registry
weights still come from run `47276135522`. Three files have source timings
and use the 1,000 ms registry fallback, `tests/ci-shards.test.ts`,
`tests/current-config-staleness.test.ts` and `tests/next-requirements.test.ts`.
The planner discovers files in the checkout and uses the same 1,000 ms
default for any newly discovered file without a weight for its mode.

Source shard 1 owns the #1073 source-only test. Shard 1 in each workflow
owns the standalone `tests/tmp-leak-check.test.ts` regression controls.
Every shard runs under the existing TMP leak guard with its own isolated
temp root. `source-linked` verifies the required exact names once, including
#1073 in its owning shard, and requires both observed Review child kinds
across the source suite. Each verdict verifies the union of consumer-case
registrations, passes and skips against its mode and requires a file census
from every successful shard.

## Generator and fixture checks

Run from the repository root. `<fresh dir>` is a non-existent path inside a new
temporary directory (for example `"$(mktemp -d)/out"`); the scripts create it
and refuse an existing path. Held by `tests/generator-check-table.test.ts`.

| Script | Exact check invocation | What it verifies |
| --- | --- | --- |
| `scripts/generate-adopted-animations-fixture.ts` | `bun scripts/generate-adopted-animations-fixture.ts <fresh dir> --check` | `tests/fixtures/adopted-animations/` reproduced through released rig registration and review writers, followed by current rig and Parts adoption. The released Core in the temporary install writes PNGs with the deflate of the pinned Core, so the bytes do not depend on the Bun version. |
| `scripts/generate-collection-pin-fixture.ts` | `bun scripts/generate-collection-pin-fixture.ts <fresh dir> --check` | `tests/fixtures/collection-pin.json` reproduced through the collection pin writer with a seeded historical explicit lock. |
| `scripts/generate-composed-direction-fixture.ts` | `bun scripts/generate-composed-direction-fixture.ts --check`; `bun scripts/generate-composed-direction-fixture.ts --clip --check`; `bun scripts/generate-composed-direction-fixture.ts --wind --check` | Input inventories, bytes and Parts `rig` + `check` builds for `templates/example-composed-direction/`, `templates/example-composed-clip/` and `templates/example-composed-wind/`. |
| `scripts/generate-correction-fixture.ts` | `bun scripts/generate-correction-fixture.ts <fresh dir> --check` | `tests/fixtures/correction-api-path/` consumer correction records and review-read receipts. |
| `scripts/generate-current-direction-correction-fixture.ts` | `bun scripts/generate-current-direction-correction-fixture.ts <fresh dir> --check` | `tests/fixtures/correction-current-direction/` current-path direction correction files through the public writers. |
| `scripts/generate-example-chain.ts` | `bun scripts/generate-example-chain.ts <fresh dir> --check` | `templates/example-chain/` file SHA-256s, `chain.json` step order, checkpoint checks and reader results against `scripts/example-chain-baseline.json`. |
| `scripts/generate-example-choices.ts` | `bun scripts/generate-example-choices.ts <fresh dir> --check` | `templates/example-interview-options/` and `templates/example-interview-choice.json` option snapshots, answers and negative controls. |
| `scripts/generate-example-current.ts` | `bun scripts/generate-example-current.ts <fresh dir> --check` | `templates/example-current/` from `init` to `accepted` at 0 refusals and 0 warnings (consumer registry install; `core#1061`). |
| `scripts/generate-example-draft.ts` | `bun scripts/generate-example-draft.ts <fresh dir> --check` | `templates/example-draft/` (`config.json`, `interview-requirements.json` and `out/`) from installed `@rig-c/parts` and `@rig-c/core`. |
| `scripts/generate-example-parts.ts` | `bun scripts/generate-example-parts.ts <fresh dir> --check` | `parts.json`, `painting_in_rig.png` and `parts/*.png` under `templates/example-draft/input/` from `@rig-c/parts assemble`. |
| `scripts/generate-example-remesh.ts` | `bun scripts/generate-example-remesh.ts <fresh dir> --check` | `templates/example-remesh/` file SHA-256s, pre-amendment checks and reader results against `scripts/example-remesh-baseline.json`. |
| `scripts/generate-historical-figure-mask-fixture.ts` | `bun scripts/generate-historical-figure-mask-fixture.ts <fresh dir> --check` | `tests/fixtures/historical-review/figure-mask/` verdicts written by Create 1.27.0 on intact inputs and evidence bytes changed after approval. |
| `scripts/generate-historical-review-fixture.ts` | `bun scripts/generate-historical-review-fixture.ts <fresh dir> --check` | Numbered verdicts, signoffs, Review events and act receipts written by Create 1.0.0, 1.8.0, 1.19.0 and 1.27.0 under `tests/fixtures/historical-review/`. |
| `scripts/generate-intake-fixture.ts` | `bun scripts/generate-intake-fixture.ts <fresh dir> --check` | `tests/fixtures/intake/preflight.json` from the pinned `@rig-c/parts head-crop-preflight` CLI. |
| `scripts/generate-invariants-example.ts` | `bun scripts/generate-invariants-example.ts <fresh dir> --check` | `templates/example-invariants/invariants.json` translated from `templates/example-numbered/example-project.json`. |
| `scripts/check-direction-fixture-hashes.ts` | `bun scripts/check-direction-fixture-hashes.ts` | Recorded file SHA-256 digests across JSON files and run stamps in `templates/example-numbered/example-direction/`. |
| `scripts/check-example-numbered.ts` | `bun scripts/check-example-numbered.ts <fresh dir> --check` | `templates/example-numbered/` file SHA-256s, reader results and adoption results against `scripts/example-numbered-baseline.json`. |
| `scripts/verify-example-seals.ts` | `bun scripts/verify-example-seals.ts` | `templates/example-chain/` checkpoint seal declarations (`files[]` and `project_sha256`). |

`scripts/check-source-pins.ts` checks sibling checkout git ancestry in
`source-linked` CI rather than committed fixture bytes
(`tests/source-pin-ancestry.test.ts`). `scripts/verify-example-seals.ts` also
accepts `--stage`, `--pack` and `--tarball` for release tarball checks
(`RELEASING.md`).
