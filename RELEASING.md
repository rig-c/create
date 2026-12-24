# Releasing @rig-c/create

The first public version, `1.0.0`, was published manually. From the second
version on, the cut is **merge the release PR → tag on main → `release.yml`
publishes**. The owner chooses and bumps each version in the release PR.
The owner sets the npm trusted publisher for `@rig-c/create` on npm to repository
`rig-c/create` and workflow filename `release.yml`. This is an npm setting,
not a repository secret. The workflow uses OIDC with provenance on GitHub-hosted
runners; it needs no npm token or OTP. The owner configures the same trusted
publisher for the convenience alias `rig-create`.

1.0.3 was tagged and not published; 1.0.4 carries its contents.

## Prepare the candidate

1. Read the current `AGENTS.md` and the release issue. Keep `private` absent and
   audit the `files` allowlist: runtime source, templates, README, licence and
   the README-linked docs. `docs/CHECKS.md` is also read by `next` at runtime.
   Repository tests, workflows and development instructions do not ship.
   Scripts are excluded except `scripts/verify-example-seals.ts` and its
   `scripts/npm-json.ts` reader, explicitly included in `files`.
2. Choose an unused version and edit `package.json` manually. Do not use an
   automatic version command that also commits or tags. Update `bun.lock` with
   Bun when the manifest changes require it. Keep dependency pins exact and
   published; a package-version bump alone does not advance dependency pins.
3. Apply the complete dependency-pin checklist below for any release-pin bump.
   Do not move a pin to an unpublished version or substitute a sibling checkout.
4. Run typecheck, lint and the tests mechanically identified from the changed
   paths and module references, following the current validation policy. Lint
   and the pre-commit hook need the Bun in `.bun-version` or newer. For a
   focused checkout run, use `bun test --timeout 30000 <test-file> ...`.
   Checkout runs require the explicit `--timeout 30000` flag to apply CI's
   30-second default across every file. The preload in `tests/test-timeout.ts`
   only sets the default for the first file Bun runs. A test that needs a
   different deadline sets its own per-test timeout. Review
   every command's exit and first error. Required PR checks and the cross-family
   review in `AGENTS.md` must pass at the candidate head before release.
   Before the release PR opens, run the whole suite once at the candidate
   head; a selection is not enough for a release. A moved dependency pin
   changes version strings in fixtures and expectations that no path-based
   selection predicts: the 2.4.0 candidate went red on a frozen-fixture test
   that the selection skipped.
   Any full-suite census run ahead of the release PR runs with the version
   already bumped in `package.json`, through `bun scripts/run-registry-ci.ts` or
   `bun test --timeout 30000`.
   Running Create's version feeds checks such
   as `CREATE_PIN_MISMATCH`, so a census at the old version cannot see what the
   bump changes: the 2.0.0 candidate went red on 49 tests that a census at
   1.27.0 passed.
5. Follow [Verify the release candidate](#verify-the-release-candidate): stage
   the package outside the repository, run native `npm pack` in that directory,
   verify the exact resulting tarball, then try publication with `--dry-run`.
   Never pack the checkout directly: its nested ignore rules omit sealed files.
   Record the exact file list, entry count, packed and unpacked byte sizes,
   integrity and tarball SHA-256. Audit public content and runtime reads,
   including `readFileSync`, `import.meta.dir` and `new URL`. A runtime dependency
   on an excluded test or script blocks release; do not add those development
   folders to hide it.
6. In an empty directory outside the repository, install that tarball using Bun
   and registry dependencies. Run the installed `rig-create --help`,
   `rig-create init p1`, `rig-create interview --check p1 --json` and
   `rig-create next p1 --json`. Try normal init first; use `--no-install` only
   when needed and retain the original failure. A fresh interview's missing-work
   refusals are expected; missing runtime files or imports are release blockers.
7. Repeat in another empty directory with
   `bunx --package <absolute-tarball-path> rig-create` followed by the same four
   command arguments. Verify both routes resolve the tarball, not a checkout or
   global installation. Keep command, exit, first-error and output receipts.

## Verify the release candidate

For a release candidate, from the create source checkout run the same staging
and native pack sequence as CI and the release workflow. The manual dry-run
below assumes the exact candidate version was confirmed unpublished by a
structured E404 from `npm view`. CI enforces that lookup: an exact published
version skips the dry-run, and every lookup failure other than structured E404
stops the smoke. Use a fresh staging path outside the repository:

```sh
(
  set -euo pipefail
  stage_root="$(mktemp -d)"
  bun scripts/verify-example-seals.ts --stage "$stage_root/source"
  cd "$stage_root/source"
  npm pack --dry-run --json
  x="$(npm pack . --pack-destination .)"
  bun scripts/verify-example-seals.ts --tarball "$x"
  npm publish "$x" --dry-run --access public
)
```

PR CI has no `id-token` permission and omits provenance; only the real release
workflow performs provenance publication. If registry lookup or auth blocks the
dry-run, record that in one line and stop at the verified tarball; do not publish.
A successful dry-run does not verify real provenance signing, the OIDC exchange
or registry publication.

The existing one-command pack gate uses the same staging function:

```sh
bun scripts/verify-example-seals.ts --pack /tmp/create-package-check
# Or check an existing candidate tarball:
bun scripts/verify-example-seals.ts --tarball /path/to/candidate.tgz
```

`--pack` copies the package allowlist into temporary staging, adds `.npmignore`
only beside staged example `.gitignore` files, then runs `npm pack`. Root ignore
rules and `files` globs alone do not override the nested exclusions. Direct
`npm pack .` on the checkout still omits sealed files. CI and the release
workflow use `--stage <fresh-dir>` to retain the same gated staging tree, run
native `npm pack` there, and verify that exact output with `--tarball` before
publication or its dry-run. The eight staged `.npmignore` files ship too,
preserving the same bytes through the existing alias repacker. Repository
ignore files, example bytes and seals stay unchanged. The gate extracts the
tarball, checks the seals, and compares every template byte with the source,
including example-remesh. Both tarball modes also delete a sealed `.gitignore`
in the disposable extraction and require its exact missing-file diagnostic
before succeeding. The release workflow also verifies the exact alias output
before publishing it.

The package `files` allowlist includes `scripts/verify-example-seals.ts` so the
installed check needs no checkout or generator. Complete examples increase the
package size; no example assets are trimmed to offset that growth.

## Walk the candidate on a consumer project clone

Before a minor or major release, walk the candidate CLI on a `cp -cR` clone of
a consumer project. Never walk the live folder. The walk records:

- each writer's command, exit code, and the commit it made
  (`git show --name-only`);
- `interview --check` before and after, with no new refusal on recorded data;
- the full `history` output, every line distinct;
- the hashes of untracked agent files, unchanged at the end.

## Dependency pins: AGENTS.md invariant 4

The development pin in `scripts/source-ci-pins.json` and release pins in
`package.json` and `bun.lock` move independently. Development pins may advance
to sibling main SHAs at or after the registry pins' release tags. A dev-only
bump does not rewrite release templates. Release pins use published exact
versions, never ranges. The play floor is the dependency declared by the
release-pinned Review tag.

For every release dependency bump, check all of these:

- `package.json` and `bun.lock` agree on published exact versions.
- Update applicable entries in `src/pins.ts`.
- Update `question_set` in `templates/project.json`,
  `templates/collection.json` and `templates/example-current/project.json`.
- Update versioned links in `docs/`.
- Keep the transitive `@rig-c/core` equal to the version parts pins.
- Regenerate the current worked example with `scripts/generate-example-current.ts`.
  The numbered split captions stay bound to their frozen source.
  Never hand-edit producer bytes or reserialize entire JSON templates.
- Confirm no old release version string remains in current pin declarations.
- Re-evaluate `scripts/source-only-tests.json` when the published dependencies
  gain a formerly source-only capability; remove the applicable exclusion and
  verify that exact test executes and passes with registry dependencies.

`source-linked` runs typecheck, lint and the full suite with isolated source
links, retaining exact-name coverage and child-resolution checks. Registry
`check` continues on every PR until main branch protection requires only
`source-linked`; only then does a one-line follow-up remove its general PR
condition. Registry checks remain on main pushes, manual dispatches and PRs
labelled `release`, the explicit Create release trigger. After that protection
change, a consumer-entry generation failure is caught on main rather than on
the PR. Release preparation must include the registry result.

Open the release PR with the label in the same command
(`gh pr create --label release`). The registry `check` workflow starts on
`labeled`, `synchronize` and `reopened`, not on `opened`, so a release PR gets
exactly one registry `check` run per head, and `source-linked` never runs on a
label event. Add no other label to a release PR after it opens: an unrelated
label starts a registry-check run whose job is skipped, and that skipped run
becomes the latest `check` on the head.

## Tag publication

On HQ's "LGTM #NNN at <full head>", the tower merges the release PR by hand
with `--match-head-commit` at that head. It then verifies the exact main
commit, the version and green main checks, and pushes the annotated strict
`vX.Y.Z` tag on that commit. It watches `release.yml`, confirms the published
package from a fresh directory, and creates the GitHub release with the
reviewed notes. None of this is a side effect of package scripts. Publishing
credentials and npm trusted publishing stay with the owner. On a red release
step, stop, do not touch the tag, and report.

### When the tag may go ahead of the main run

The main run after the squash merge normally decides the tag, because a PR's
green result is usually for a different tree than main's. When the squash
commit has exactly the tree the PR's deciding run tested, the main run repeats
the same jobs on the same bytes. The releaser may then tag without waiting for
it, under all three conditions:

1. **The trees are measured equal.** Compare `git rev-parse <squash>^{tree}`
   with the tree of the commit the PR's deciding run checked out (from that
   run's checkout log, or `git rev-parse <sha>^{tree}` of the commit it names).
   Record both tree SHAs in the cut report. Main must not move between that run
   and the merge; the tree comparison proves it did not.
2. **Both PR jobs succeeded on the attempt GitHub counts as latest.** That means
   `source-linked` and the registry `check`, on the same head. A green job in an
   older run does not count when a newer run of that check is cancelled or
   skipped.
3. **The main run is still read.** It keeps running after the tag, and the cut
   report adds whether it finished green or red. A red main run on an equal tree
   is a flake or an environment change: rerun it once. If it is red again, it is
   a release incident, and the remedy is to deprecate the version and patch from
   main.

If the trees differ for any reason, or either PR job is not a success on the
latest attempt, wait for the main run as before.

Evidence: in v1.23.9 and v1.23.10 the PR head, the squash commit and the tag
all had one tree (`c8144fa5…` and `a564f7da…`). The main run re-proved it in
about 29 and 31 minutes (registry `check`), and the tag was pushed 55 s and
2 min 39 s after the run finished. `release.yml` does not read Actions results.
Its own tag-time checks (tag form, reachability from main, an unpublished
version, the example seals, and confirmation that the registry serves both
names) still run on every tag.

`.github/workflows/release.yml` resolves the tag to a full commit SHA and
requires that SHA to match the run's `GITHUB_SHA` and fetched tag, be reachable
from `origin/main`, and contain exactly `@rig-c/create@X.Y.Z` in `package.json`.
It refuses an already published version. The publish job checks out that
validated SHA, packs the package, publishes it with `--provenance --access public`
over OIDC, then publishes `rig-create` with the same provenance flags. The alias
is packed using `scripts/alias_tarball.ts`, ported from Review: only the manifest's
name line changes, every other unpacked byte must match the exact scoped
tarball just published before alias publication,
and internal packs suppress lifecycle scripts. Both names must be served by
the registry for confirmation to pass.

After both jobs succeed and `npm view` serves both names at the version, create
the GitHub release for the tag:

```sh
gh release create vX.Y.Z --repo rig-c/create --verify-tag --title vX.Y.Z --generate-notes
```

This step stays outside `release.yml`, so the publishing job keeps only
`contents: read` and `id-token: write`.

If the tag push did not publish (for example, a registry or signing outage),
first check whether npm already serves either name at the version. If neither
is published, rerun the
same workflow on the existing tag:

```sh
gh workflow run release.yml --ref vX.Y.Z -f tag=vX.Y.Z
```

If only the scoped name was published, the selector refuses to republish it.
Use the owner-directed manual fallback to publish only the missing alias, after
packing it from the reviewed scoped tarball and verifying byte equality with
`scripts/alias_tarball.ts compare`. Do not retry the scoped publication.

A dispatch on a branch is refused. Do not move the cut tag or dispatch on main:
npm provenance records the run's `GITHUB_SHA`. A failed registry confirmation
does not undo a publication; inspect npm before attempting recovery.

### A maintenance release on an older major

`release.yml` publishes both names without `--tag`, so npm moves `latest` to
whatever version it publishes. A later 1.x hotfix (for numbered projects that
stay on Create 1.27.x) would therefore take `latest` away from 2.x. Before such
a hotfix is cut, the release workflow needs a dist-tag input (for example
`--tag v1-maintenance`) for both publish steps, reviewed in its own PR. No
workflow change is made until a hotfix is needed. If a 1.x version is ever
published as `latest` by mistake, restore the tag with
`npm dist-tag add @rig-c/create@<2.x version> latest` and the same for
`rig-create`.

## Manual fallback

Use manual publication when trusted publishing is unavailable and tag-based
workflow recovery cannot complete, after the owner explicitly chooses the
fallback and confirms the version is still unpublished. Reuse the reviewed
candidate identity and repeat packing and consumer validation if its bytes
changed. Manual publication does not prove the workflow's OIDC/provenance path;
that proof is the next real workflow cut, not a test release.

The owner authenticates to npm interactively, confirms the intended account
and scope access, and publishes the reviewed tarball from an interactive
terminal:

```sh
npm login
npm whoami
npm publish <reviewed-tarball-path> --access public
```

Complete npm's interactive 2FA/browser prompt. If authentication cannot finish,
stop and resolve it interactively; do not add `--otp`, embed credentials or
add stored npm credentials to the workflow. If the candidate bytes change,
repeat packing and consumer validation before publishing.

After publication, verify the registry version and integrity against the
reviewed tarball. In a new empty directory, run the README's published-version
install and CLI quickstart. Record the registry, tag and GitHub release URLs,
commit, tarball hash, checks and any unverified boundary in the release issue.
