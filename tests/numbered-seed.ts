/**
 * Test-only synthetic retained-record seeders for reader suites after
 * Create#986 step 4 removed the numbered build and seal writers.
 *
 * These helpers construct historical `drafts[]`, `versions[]` (`rig` with
 * `registration` / `review_package`, and `post` with `evidence/direction/v<N>.json`
 * or `outputs/v<N>/compose`), and `scenes[]` records directly on disk so
 * surviving readers and validators stay covered without production writers.
 */
export { seedRetainedReviewPackage, materializeReviewPackageOnVersion } from './numbered-review.ts';
export { seedRetainedDraft } from './numbered-draft.ts';
export { seedRetainedScene, seedRetainedDirectionPost } from './numbered-direction.ts';
export { seedPathAdapter } from './numbered-adapter.ts';
export { seedRetainedRigVersion } from './numbered-rig.ts';
