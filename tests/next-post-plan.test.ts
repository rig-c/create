import { test } from 'bun:test';
import { checkOptionSetGuidance, checkMotionAndSceneGuidance } from './next-post-plan-guidance.ts';
import { restoreCompositionPlan, retainSignedPostApproval, refuseUneditedRevision } from './next-post-plan-recovery.ts';
import { repairTiledTake, identifyAcceptedComposition, requireRecordedDirection, requireFreshTake } from './next-post-plan-takes.ts';

test('#1131 next restores the composition plan after advancing to direction and direction write explains the same recovery', restoreCompositionPlan);

test('an optional post approval retains its signed answer and plan after a repick and replacement', retainSignedPostApproval);

test('#1189 repicking post_composition omits superseded row text and refuses an unedited shell paste', refuseUneditedRevision);

test.each([['unrecorded', false], ['recorded', true]] as const)('#1229 next repairs a tiled take with %s direction and #1233 derives length from composition', repairTiledTake);

test('#1228 DIRECTION_COMPOSE_CHOICE_MISMATCH and next name the accepted post_composition set path and option id', identifyAcceptedComposition);

test('#1230 next offers explicit composition done only after direction output is recorded', requireRecordedDirection);

test.each([['post_composition', 'composition'], ['camera_depth', 'camera'], ['post_timing', 'timing']] as const)('#1252 a %s answer newer than the recorded take blocks done and asks for a new take', requireFreshTake);

test('#1235 scratch option sets name evidence/interview/ on INTERVIEW_OPTIONS_FILE, and INTERVIEW_INCOMPLETE fix names the interview writers', checkOptionSetGuidance);

test('#1235 Motion before direction and Parts scene after entry name only required flags and the exact character build contents', checkMotionAndSceneGuidance);
