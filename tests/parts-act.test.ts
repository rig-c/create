import { afterEach, test } from 'bun:test';
import { cleanupPartsActFixtures } from './parts-act-fixture.ts';
import {
  uncoveredEditClearsOnApproval,
  refusesStaleSourceReplay,
  retainsApprovalAcrossRiggingSignoff,
  refusesChangedPlan,
  ownerAmendmentLapsesApproval,
} from './parts-act-source.ts';
import {
  retainsCommentsVerdictEvidence,
  publishesAndSignsFromOneApproval,
  legacyProducerRetainsSignoffGate,
  retainsSemanticVerdict,
  retainsAssembledVisibleLayers,
  retainsPreviousDraftComparison,
  refusesCompetingHumanValueFlags,
  ordersCliAndActReceipts,
  validatesApprovalFoldLedger,
  retainsSeparateHistoricalSignoff,
  keepsOwnerHostVerdictRecordBytes,
} from './parts-act-verdicts.ts';
import {
  reconcilesFailedRebuildPublication,
  unboundDraftAllocatesNoOutbox,
  publishesStandaloneDraftWithoutModel,
  bindsBuildRootDraft,
  bindsPaintingToDraftPublication,
} from './parts-act-publication.ts';
import { checksLegacyIssueListVerdicts } from './parts-act-legacy.ts';

afterEach(cleanupPartsActFixtures);

// Keep registrations here for the CI file census and exact-name source coverage.

const SINGLE_ACT_TIMEOUT_MS = 10_000;
const MULTI_SPAWN_TIMEOUT_MS = 15_000;
const DUAL_REPLAY_TIMEOUT_MS = 20_000;

test(
  'an uncovered part edit leaves step completion runnable and historical parts approval clears it',
  uncoveredEditClearsOnApproval,
  MULTI_SPAWN_TIMEOUT_MS,
);

for (const verdict of ['approved', 'changes-requested'] as const) {
  test(
    `@6 ${verdict} normal parts ingest and replay retain actual bound evidence`,
    () => retainsCommentsVerdictEvidence(verdict),
    DUAL_REPLAY_TIMEOUT_MS,
  );
}

test('bound draft publishes ready evidence and atomically signs from one approval', publishesAndSignsFromOneApproval, MULTI_SPAWN_TIMEOUT_MS);

test('legacy owner-shaped producer verdict retains the structure and signoff gate', legacyProducerRetainsSignoffGate);

for (const [verdict, part, mesh] of [
  ['approved', 'clean', 'clean'], ['changes-requested', 'flagged', 'clean'],
  ['changes-requested', 'clean', 'flagged'],
] as const) test(
  `semantic ${verdict}/${part}/${mesh} retains every outcome and folds only approval`,
  () => retainsSemanticVerdict(verdict, part, mesh),
  SINGLE_ACT_TIMEOUT_MS,
);

test('#664 retains the assembled visible layers exported with a Parts issue', retainsAssembledVisibleLayers, SINGLE_ACT_TIMEOUT_MS);

test('#664 ingests a previous-draft comparison with its exact Review source declaration', retainsPreviousDraftComparison, SINGLE_ACT_TIMEOUT_MS);

for (const source of ['parts', 'config'] as const) test(
  `changed ${source} refuses stale replay without a record write`,
  () => refusesStaleSourceReplay(source),
  MULTI_SPAWN_TIMEOUT_MS,
);

test('a new-id rebuild with failed publication retries through job reconcile', reconcilesFailedRebuildPublication, MULTI_SPAWN_TIMEOUT_MS);

test('unbound draft seed allocates no job outbox', unboundDraftAllocatesNoOutbox);

test(
  'standalone draft without a compiled model publishes through image references',
  publishesStandaloneDraftWithoutModel,
  SINGLE_ACT_TIMEOUT_MS,
);

test('build-root draft binds its own parts inventory and compiled output', bindsBuildRootDraft, SINGLE_ACT_TIMEOUT_MS);

test('competing human value flags refuse without record mutation', refusesCompetingHumanValueFlags, SINGLE_ACT_TIMEOUT_MS);

test(
  'retained parts approval survives a stored rigging signoff checkpoint change and still rejects changed images',
  retainsApprovalAcrossRiggingSignoff,
  MULTI_SPAWN_TIMEOUT_MS,
);

test('changed plan still refuses first ingest and replay before deduplication', refusesChangedPlan, DUAL_REPLAY_TIMEOUT_MS);

test('CLI and act receipts share current-verdict ordering', ordersCliAndActReceipts, MULTI_SPAWN_TIMEOUT_MS);

test(
  '#686 owner amendment lapses parts approval and view-only openDraftPublication asks nothing',
  ownerAmendmentLapsesApproval,
  MULTI_SPAWN_TIMEOUT_MS,
);

test(
  'act@5 issue-list parts verdict decodes, enforces verdict/issues invariant and checks manifest inclusion and draft panels',
  checksLegacyIssueListVerdicts,
);

test(
  'draft publication binds inputs[0] in producer.source, seals it in files, and refuses missing or drifted painting bytes before manifest write',
  bindsPaintingToDraftPublication,
);

test('fold ledger binds approval authority, draft, evidence and unique signature', validatesApprovalFoldLedger, SINGLE_ACT_TIMEOUT_MS);

test(
  'historical approved UI receipt stays unsigned on replay and accepts the old separate signoff act',
  retainsSeparateHistoricalSignoff,
  SINGLE_ACT_TIMEOUT_MS,
);

for (const verdict of ['approved', 'changes-requested'] as const) {
  test(
    `#840 an owner ${verdict} parts verdict from an owner host keeps its record bytes`,
    () => keepsOwnerHostVerdictRecordBytes(verdict),
    MULTI_SPAWN_TIMEOUT_MS,
  );
}
