# Frozen post-cutoff Create 3.0.0 records

These projects came from the published registry writers. The initial synthetic
geometric inputs come from that release's worked example. The writer clock starts
at 2026-12-04 20:00:00 UTC and advances one second per event. The replay captured
the released readers at 20:05 UTC on the sealed copies.

- `accepted` completes all four stages, including a done `constraints` step.
  It retains the Review request for a one-pixel lantern color change and the changed
  Parts produced after that request. It also retains a no-change response
  closed with an `evidence/comments/` note via the old `--after` writer.
- `motion-open` forks the same walk after recording motion and retains an open
  rig pose comment while the project is at motion.

The synthetic Review acts carry hashes of the displayed bytes. The replay
substitutes the Review transport with a local fixture adapter. Create 3.0.0
decodes and writes the receipts and closures using its release logic.

The one-time recorder is [record-frozen-create-3.ts](../../../scripts/record-frozen-create-3.ts).
Its provenance command is `bun scripts/record-frozen-create-3.ts <fresh dir>`.
It runs `npm ci --ignore-scripts` for the pinned Create 3.0.0, Parts 2.72.0,
Review 5.3.1 and Core 3.12.0. [producer-lock.json](producer-lock.json) records
the exact tarball URLs and SRI digests for the full registry dependency tree.
[manifest.json](manifest.json) seals the lock, snapshot inventory and released
reader outcomes. Git metadata and temporary authoring files are excluded.

Preserve the checked-in bytes. CI verifies the SHA-256 seals, checks the clock
against all `*_SINCE` constants, and compares the current readers with the
recorded 3.0.0 results without a registry install.
