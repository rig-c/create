import { type PhysicsOnlyClip } from './compose-wind.ts';
import type { Finding } from './check-context.ts';
import { type OpenDirectionComment } from './feedback.ts';
import type { Json, JsonObject } from './templates.ts';
import { type NextComment } from './comment-closures.ts';

export const NEXT_SCHEMA = 'rig-create/next@1';

export const NEXT_HELP = `next [<project dir>] [--json]
  Derive the next moves and whose they are (agent | producer | human) from project.json.
  Refusals come first with their CHECKS.md remedy; writes nothing.`;

export type NextRole = 'agent' | 'producer' | 'human';

export interface NextRefusal {
  code: string;
  field: string;
  message: string;
  fix: string;
}

export interface NextCollectionRefusal {
  code: string;
  path: string;
  message: string;
  remedy: string;
}

export interface NextCollectionMember {
  name: string;
  command: string;
  runnable_command?: string;
}

export interface NextCollectionReport {
  kind: 'collection';
  collection_dir: string;
  stage: string | null;
  effective_stage: string | null;
  refusals: NextCollectionRefusal[];
  members: NextCollectionMember[];
  moves?: NextMove[];
}

export interface NextReviewAct {
  kind: 'parts-verdict' | 'review-verdict' | 'signoff' | 'signoff-checkpoint';
  stage: string;
  draft_id?: string;
  question_id?: string;
  option_set_id?: string;
  version_id?: string;
  review?: string;
  step_id?: string;
  job_id?: string;
}

export interface NextLapse {
  code: string;
  source_field: string;
  target_field: string;
  reopen_id?: string;
  amendment_id?: string;
  message: string;
}

export interface NextMove {
  role: NextRole;
  field: string;
  awaits: string;
  command: string | null;
  runnable_command?: string;
  act: string;
  value_shape?: string;
  review_act?: NextReviewAct;
  lapse?: NextLapse;
  unanswered_by_record?: string;
}

export interface NextReport {
  schema: typeof NEXT_SCHEMA;
  project_id: string;
  stage: string;
  effective_stage: string;
  accepted: boolean;
  refusals: NextRefusal[];
  warnings?: Finding[];
  bust_landmark_commands?: string[];
  bust_landmark_runnable_commands?: string[];
  /** Projected post option-set `context` for the recorded rig or current scene; never a new record. */
  post_option_context?: JsonObject;
  /** Physics clips reported by Parts for drafting the post composition options. */
  post_composition_physics_clips?: (PhysicsOnlyClip & { constraint_count: number })[];
  post_composition_physics_guidance?: string;
  post_timing_guidance?: string;
  /** A later direction writer command, shown while a prerequisite still owns the next move. */
  direction_intent_follow_up?: { command: string; runnable_command?: string; act: string };
  /** A view of existing answers, never a new project record. */
  answers?: { question_id: string; field: string; by: Json; at: Json; picks: { ask: Json; option_id: Json; label: Json }[]; command?: string; runnable_command?: string }[];
  /** Current-output comments with live `current` / `earlier` status and closure state (#1064). */
  comments?: NextComment[];
  open_direction_comments?: OpenDirectionComment[];
  awaits: string[];
  moves: NextMove[];
}
