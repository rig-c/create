import { test } from 'bun:test';
import {
  closeRetriesStaleGeneration, drainCommentsOnAction, pickRecordsExplicitDiscard, pickRefusesUntilSameHostResend,
  pickWarnsAfterPreflightRefusal,
} from './candidate-retirement-actions.ts';
import {
  generalOptionCommentRecordsOther, generalRigCommentOffersBothClosures, nextShowsLiveCandidateComment,
} from './candidate-retirement-comments.ts';
import { TIMEOUT_MS } from './candidate-retirement-fixture.ts';
import { jobActsImportsAfterOpenStops, jobActsRefusesMismatchedBinding } from './candidate-retirement-job-acts.ts';
import { openReusesLinksAndRollsBackPartialPublish, openVerifiesAdoptedRigCheck } from './candidate-retirement-publication.ts';
import {
  changedLegacyRigStalesSignoff, identicalLegacyRigKeepsNode, identicalRecordsPreserveCandidates,
  laterLegacyRigGetsNewStamp, motionRefusesDuringCompose, recordRetiresChangedCandidates,
} from './candidate-retirement-records.ts';

const actions = [
  ['pick', '#1171 candidate pick drains finalized comments and leaves the question host untouched'],
  ['set replacement', '#1171 candidate set replacement drains finalized comments and leaves the question host untouched'],
  ['close', '#1171 candidate close drains finalized comments and leaves the question host untouched'],
] as const;

for (const [action, name] of actions) {
  test(name, () => drainCommentsOnAction(action), TIMEOUT_MS);
}

test('#1264 candidate pick refuses before writing, then a finalized same-host resend clears and drains', pickRefusesUntilSameHostResend, TIMEOUT_MS);
test('#1264 explicit discard records the refused candidate submit on the stored answer', pickRecordsExplicitDiscard, TIMEOUT_MS);
test('#1264 candidate pick warns and keeps the listener when a submit is refused after preflight', pickWarnsAfterPreflightRefusal, TIMEOUT_MS);
test('#1171 candidate close retries a stale generation and drains the late finalized comment', closeRetriesStaleGeneration, TIMEOUT_MS);

const sourceChanges = [
  ['rig', 'model', '#1171 record rig retires candidates bound to the replaced model and retains finalized comments'],
  ['rig', 'rig-check', '#1171 record rig retires candidates when a sealed rig input changes with the same model'],
  ['motion', 'frames', '#1171 record motion retires candidates bound to the replaced frame set and retains finalized comments'],
] as const;

for (const [kind, change, name] of sourceChanges) {
  test(name, () => recordRetiresChangedCandidates(kind, change), TIMEOUT_MS);
}

test('#1171 identical rig and motion re-records preserve live candidate links and finalized comments', identicalRecordsPreserveCandidates, TIMEOUT_MS);
test('an identical re-record keeps an unstamped earlier-release rig node and its signoff', identicalLegacyRigKeepsNode, TIMEOUT_MS);
test('a changed re-record of an unstamped earlier-release rig still stales its signoff', changedLegacyRigStalesSignoff, TIMEOUT_MS);
test('an identical re-record of an unstamped earlier-release rig a minute later is a new stamped node and its signoff stays valid', laterLegacyRigGetsNewStamp, TIMEOUT_MS);
test('#1171 record motion refuses during candidate compose and retry drains both live batches', motionRefusesDuringCompose, TIMEOUT_MS);

test('#1171 candidate open reuses the same links and a partial publish failure exposes none', openReusesLinksAndRollsBackPartialPublish, TIMEOUT_MS);
test('#1171 candidate open verifies a check retained only in adopted rig registration', openVerifiesAdoptedRigCheck, TIMEOUT_MS);

test('#1171 next shows a recorded candidate comment while its package is live', nextShowsLiveCandidateComment, TIMEOUT_MS);
test('#1635 a general option-set comment records Other and closes using the printed keep move', generalOptionCommentRecordsOther, TIMEOUT_MS);
test('#1635 a general comment on a recorded rig still offers both output closures', generalRigCommentOffersBothClosures, TIMEOUT_MS);

test('#1209 job acts lists and imports finalized candidate comments after candidate open stops', jobActsImportsAfterOpenStops, TIMEOUT_MS);
test('#1216 job acts reports JOB_HOST_ATTACH_REFUSED when a candidate host binding cannot attach', jobActsRefusesMismatchedBinding, TIMEOUT_MS);
