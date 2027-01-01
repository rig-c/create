import { test } from 'bun:test';
import { registerRetainedComposition } from './next-post-composition-retained.ts';
import { registerMotionHandoff } from './next-post-composition-motion.ts';
import { registerCandidatePreview } from './next-post-composition-preview.ts';
import { registerCompositionChronology } from './next-post-composition-chronology.ts';
import { registerDelegatedPicks } from './next-post-composition-delegation.ts';

registerRetainedComposition(test);
registerMotionHandoff(test);
registerCandidatePreview(test);
registerCompositionChronology(test);
registerDelegatedPicks(test);
