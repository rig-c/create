import type { FeedbackFinding, FeedbackReaders } from './feedback-references.ts';
import type { FeedbackSummary } from './feedback-report.ts';
import type { Json, JsonObject } from './templates.ts';
import { WAYPOINT_ASKS } from './waypoints.ts';

interface VerdictGuide {
  readonly id: string;
  readonly kind: string;
  readonly path: string;
}

interface VerdictContext {
  readonly refusals: FeedbackFinding[];
  readonly warnings: FeedbackFinding[];
}

interface VerdictReaders<Context, Guide> extends FeedbackReaders {
  readonly answersOf: (item: Guide, ctx: Context) => JsonObject[];
  readonly askAnswers: (item: Guide, ctx: Context, id: string) => JsonObject[];
  readonly itemFor: (ctx: Context, id: string) => Guide | undefined;
}

export const VERDICTS = ['accepted', 'bounced', 'provisional'] as const;
export const ANSWER_WAS = ['user', 'delegated', 'not-asked'] as const;

/** The `source` of a guide sentence added from feedback on version `n`. */
export function feedbackSource(n: number): string {
  return `polish feedback, v${n}`;
}

/** Validate an explicit delegated feedback ask against one current or historical answer. */
function feedbackAsk<Context, Guide extends VerdictGuide>(
  { asArray, isObject, askAnswers }: VerdictReaders<Context, Guide>, item: Guide, ctx: Context, ask: Json | undefined,
): { code: string; message: string } | null {
  if (typeof ask !== 'string' || !Object.hasOwn(WAYPOINT_ASKS, item.id) || !WAYPOINT_ASKS[item.id]?.some((entry) => entry.id === ask)) {
    return { code: 'FEEDBACK_ASK_UNKNOWN', message: `guide '${item.id}' has no ask ${JSON.stringify(ask ?? null)}; name a canonical ask recorded by this guide` };
  }
  const recorded = askAnswers(item, ctx, ask);
  if (recorded.length === 0) return { code: 'FEEDBACK_ASK_UNRECORDED', message: `guide '${item.id}' does not record ask '${ask}'; record its delegation before naming it in feedback` };
  if (!recorded.some((answer) => asArray(answer.asks).some((entry) => isObject(entry) && entry.id === ask && entry.state === 'delegated'))) {
    return { code: 'FEEDBACK_ASK_STATE', message: `guide '${item.id}' ask '${ask}' is not delegated; use the user's answer as the feedback cause` };
  }
  return null;
}

export function verdictShapeProblems({ asString }: FeedbackReaders, verdict: JsonObject, reviewAccepts: Readonly<Record<string, unknown>>): string[] {
  const problems: string[] = [];
  for (const field of ['by', 'at', 'verbatim']) if (asString(verdict[field]) === null) problems.push(`no ${field}`);
  if (!(VERDICTS as readonly Json[]).includes(verdict.verdict ?? null)) problems.push(`verdict is ${JSON.stringify(verdict.verdict ?? null)} (${VERDICTS.join(', ')})`);
  if (!(typeof verdict.review === 'string' && Object.hasOwn(reviewAccepts, verdict.review))) problems.push(`review is ${JSON.stringify(verdict.review ?? null)} (${Object.keys(reviewAccepts).join(', ')})`);
  if (!Array.isArray(verdict.on_items)) problems.push('on_items is not a list');
  return problems;
}

interface RoutedComment {
  readonly source: string;
  readonly path: string;
  readonly route: JsonObject;
}

/** The Review ledger validates the immutable act. Bind its route to that act's numbered verdict. */
export function feedbackRoutes({ asArray, isObject }: FeedbackReaders, project: JsonObject): Map<string, RoutedComment[]> {
  const routes = new Map<string, RoutedComment[]>();
  asArray(project.review_acts).forEach((entry, index) => {
    // Historical numbered verdict receipts predate the kind discriminator.
    if (!isObject(entry) || (entry.kind !== undefined && entry.kind !== 'review-verdict') || !isObject(entry.feedback_route)
      || typeof entry.version !== 'number' || !Number.isSafeInteger(entry.version) || entry.version < 1
      || typeof entry.verdict !== 'number' || !Number.isSafeInteger(entry.verdict) || entry.verdict < 0
      || typeof entry.jobId !== 'string' || typeof entry.actId !== 'string') return;
    const key = `${entry.version}:${entry.verdict}`;
    const rows = routes.get(key) ?? [];
    rows.push({ source: `review act ${entry.jobId}/${entry.actId}`, path: `review_acts[${index}].feedback_route`, route: entry.feedback_route });
    routes.set(key, rows);
  });
  return routes;
}

function hasRoutedAddition<Context, Guide extends VerdictGuide>(
  { asArray, isObject, answersOf, itemFor }: VerdictReaders<Context, Guide>, ctx: Context, version: number, verdict: JsonObject, route: JsonObject,
): boolean {
  if (typeof route.item !== 'string' || typeof route.at !== 'string' || typeof route.verbatim !== 'string' || route.verbatim === '') return false;
  const item = itemFor(ctx, route.item);
  return item?.kind === 'waypoint' && answersOf(item, ctx).some(answer => asArray(answer.additions).some(add =>
    isObject(add) && add.source === feedbackSource(version) && add.review_act === verdict.source
    && add.by === verdict.by && add.at === route.at && add.verbatim === route.verbatim));
}

export function checkVerdictItems<Context extends VerdictContext, Guide extends VerdictGuide>(
  readers: VerdictReaders<Context, Guide>, ctx: Context, version: number, verdict: JsonObject, path: string,
  preInterview: boolean, routes: readonly RoutedComment[],
): FeedbackSummary['items'] {
  const { asArray, asString, isObject, answersOf, itemFor } = readers;
  const counts = { user: 0, delegated: 0, not_asked: 0 };
  for (const { source, path: routePath, route } of routes) {
    if (source !== verdict.source) continue;
    if (hasRoutedAddition(readers, ctx, version, verdict, route)) counts.not_asked = 1;
    else ctx.refusals.push({ code: 'FEEDBACK_NOT_ADDED', path: routePath,
      message: `${routePath}: restore the exact routed owner comment in interview.waypoints[${typeof route.item === 'string' ? route.item : JSON.stringify(route.item ?? null)}].guide.additions[] or its answer history` });
  }
  for (const [index, raw] of asArray(verdict.on_items).entries()) {
    const ipath = `${path}.on_items[${index}]`;
    const id = isObject(raw) ? asString(raw.id) : null;
    const was = isObject(raw) ? raw.answer_was : undefined;
    if (id === null || (was !== 'user' && was !== 'delegated' && was !== 'not-asked')) {
      ctx.refusals.push({ code: 'VERDICT_MALFORMED', path: ipath,
        message: `${ipath}: an item is { "id": <answer id>, "answer_was": ${ANSWER_WAS.map(a => `"${a}"`).join(' | ')} }` });
      continue;
    }
    const item = itemFor(ctx, id);
    if (item === undefined) {
      ctx.refusals.push({ code: 'FEEDBACK_ITEM_UNKNOWN', path: ipath,
        message: `${ipath}: '${id}' is no framing, waypoint or post item of this interview; feedback about a decision no waypoint reaches goes to the waypoint it belongs to (an x_ prompt there, INTERVIEW.md § Questions outside this set)` });
      continue;
    }
    if (was === 'delegated' && !preInterview) {
      if (isObject(raw) && Object.hasOwn(raw, 'ask')) {
        const problem = feedbackAsk(readers, item, ctx, raw.ask);
        if (problem !== null) {
          ctx.refusals.push({ code: problem.code, path: ipath, message: `${ipath}: ${problem.message}` });
          continue;
        }
      } else if (answersOf(item, ctx).some(answer => Array.isArray(answer.asks))) {
        ctx.warnings.push({ code: 'FEEDBACK_ASK_MISSING', path: ipath,
          message: `${ipath}: guide '${id}' has per-ask coverage; add ask naming the delegated ask this feedback concerns` });
      }
    }
    // Imported verdicts predate the guide. Their historical cause needs no new addition.
    if (was === 'not-asked' && !preInterview) {
      const verbatim = asString(verdict.verbatim) ?? '';
      const source = feedbackSource(version);
      const added = answersOf(item, ctx).some(answer => asArray(answer.additions).some(add =>
        isObject(add) && add.source === source && typeof add.verbatim === 'string' && add.verbatim !== '' && verbatim.includes(add.verbatim)));
      if (!added) {
        ctx.refusals.push({ code: 'FEEDBACK_NOT_ADDED', path: ipath,
          message: `${ipath}: '${id}' was not asked, and ${item.path} has no additions[] entry with source "${source}" quoting this verdict; the feedback becomes a guide sentence before the next version is built — never a silent fix` });
        continue;
      }
    }
    counts[was === 'not-asked' ? 'not_asked' : was]++;
  }
  return counts;
}
