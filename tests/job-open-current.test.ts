import { afterAll, afterEach, test } from 'bun:test';
import { cleanCurrentJobs } from './job-open-current-fixture.ts';
import { chestCache } from './job-open-current-chest-fixture.ts';
import {
  publishPartsAndRigComments,
  keepUnrecompiledRigCommentOpen,
  republishOnlyChangedOutput,
} from './job-open-current-publication.ts';
import {
  acceptChestPartsReplacement,
  bindChestSeeds,
  republishWithoutLandmarks,
  applyChestComment,
} from './job-open-current-chest.ts';
import {
  publishDirectionComment,
  publishRetainedDirection,
  refuseOversizedPage,
} from './job-open-current-direction.ts';

afterEach(cleanCurrentJobs);
afterAll(chestCache.cleanup);

// Keep registrations here for the CI file census and exact-name source coverage.

test(
  '#1065 job open --current parts and --current rig publish review-live.json, bind git commits, and ingest act@10 comments with commit verified',
  publishPartsAndRigComments,
  25_000,
);

test('#1485 #1522 a live Review rig comment stays open after an unrecompiled edit to its sealed config', keepUnrecompiledRigCommentOpen, 30_000);

test('record rig accepts the chest Parts replacement before any owner Parts display', acceptChestPartsReplacement, 90_000);

test('#1049 current rig publication binds chest seeds to its recorded non-default config', bindChestSeeds, 90_000);

test.each(['missing', 'changed'] as const)('#1049 current rig warns on stderr and republishes without landmarks when its config is %s', republishWithoutLandmarks, 90_000);

test.each([
  { name: '#1049 applies a current rig chest comment and records the rebuilt rig', recover: false },
  { name: '#1367 history baseline recovers the current rig chest act in a fresh clone', recover: true },
])('$name', applyChestComment, 120_000);

test(
  'Bar (#1065 §5a): agent writes to project.json do not republish an open current output, while output file changes do republish',
  republishOnlyChangedOutput,
  25_000,
);

test(
  '#1089 job open --current direction publishes example-current direction@4 without scene, Review accepts it, and act@10 comments bind commit',
  publishDirectionComment,
  25_000,
);

test('#1281 publishes a 361-frame direction with a compact retained closure and the installed Review page assets', publishRetainedDirection, 25_000);

test.each([
  { fixture: 'a standalone project', git: false },
  { fixture: 'a repository with a prior manifest', git: true },
])('#1281 job open refuses an oversized playback page in $fixture', refuseOversizedPage, 15_000);
