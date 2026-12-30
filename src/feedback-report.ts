import type { Json } from './templates.ts';

export interface OpenDirectionComment {
  readonly field: 'current.direction';
  readonly verdict: string;
  readonly by: string | null;
  readonly at: string | null;
  readonly source: Json;
  readonly verbatim: string;
  readonly on_items: Json[];
}

export interface FeedbackSummary {
  /** `versions[v1].verdicts[0]` */
  readonly verdict: string;
  readonly version: number;
  readonly index: number;
  readonly review: string | null;
  readonly by: string | null;
  readonly at: string | null;
  /** The verdict's items by cause: an agent error (`user`), a cost the user chose (`delegated`), a gap in the guides (`not_asked`). */
  readonly items: { user: number; delegated: number; not_asked: number };
  /** The versions whose `answers_feedback` lists this verdict. */
  readonly answered_by: number[];
  readonly answered_by_current_direction?: true;
  readonly left_open_by_current_direction?: DirectionFeedbackLeave;
  /** `true` once a later human acceptance of the same review on the same version or a relayed withdrawal withdrew it. */
  readonly withdrawn: boolean;
  readonly withdrawn_by_owner?: true;
  /** Read through the adopted version binding while this bounce is open. */
  readonly open_direction_comment?: OpenDirectionComment;
}

export type DirectionFeedbackLeave = { version: number; verdict: number; next: 'owner' | 'agent'; reason: string };

/** Lines for the human report: one per bounced verdict, items counted by cause. */
export function formatFeedback(summaries: readonly FeedbackSummary[]): string[] {
  if (summaries.length === 0) return [];
  const total = { user: 0, delegated: 0, not_asked: 0 };
  for (const s of summaries) {
    total.user += s.items.user;
    total.delegated += s.items.delegated;
    total.not_asked += s.items.not_asked;
  }
  const lines = [
    `  feedback: ${summaries.length} bounce${summaries.length === 1 ? '' : 's'}; items ${total.user} user (agent error), ${total.delegated} delegated (the user's chosen cost), ${total.not_asked} not-asked (a guide gap)`,
  ];
  for (const s of summaries) {
    const state = s.withdrawn_by_owner ? 'withdrawn in owner chat' : s.withdrawn ? 'withdrawn by a later acceptance'
      : s.answered_by_current_direction ? 'answered by current.direction'
        : s.answered_by.length > 0 ? `answered by ${s.answered_by.map((n) => `v${n}`).join(', ')}` : 'not answered';
    lines.push(`    ${s.verdict} (${s.review ?? '?'}): ${s.items.user} user, ${s.items.delegated} delegated, ${s.items.not_asked} not-asked; ${state}`);
  }
  return lines;
}
