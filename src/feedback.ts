/**
 * Stored feedback validation (`checkFeedback`) and shared review sidecar helpers.
 * Numbered verdict writers (`review`) are retired; stored verdicts and feedback
 * references continue to validate at check time.
 */
import { validCarriedRigDraftVerdict } from './rig-draft-verdict.ts';
import { asArray, asString, collectItems, isCurrentPathProject, isObject, itemFor, type CheckReport, type Ctx, type Finding, type Item } from './check.ts';
import { ownerChatAuthorityFinding } from './owner-chat.ts';
import { answersOf, askAnswers } from './provenance.ts';
import { REVIEW_ACCEPTS } from './stages.ts';
import { WAYPOINT_ASKS } from './waypoints.ts';
import type { Json, JsonObject } from './templates.ts';
import {
  currentDirectionFeedbackRefs, directionFeedbackLeaveDetails, directionFeedbackRefFinding as invalidDirectionRef,
  feedbackReferenceFinding as referenceFinding, isHuman, refsOf, versionsOf, type FeedbackReaders,
} from './feedback-references.ts';
import type { FeedbackSummary, OpenDirectionComment } from './feedback-report.ts';
import { collectFeedbackWithdrawals, FEEDBACK_WITHDRAWALS_FIELD } from './feedback-withdrawals.ts';

export { discardReviewActOutputs, readProject, retainReviewSidecar } from './feedback-io.ts';
export { directionFeedbackLeaveDetails, parseFeedbackPair } from './feedback-references.ts';
export { formatFeedback, type DirectionFeedbackLeave, type FeedbackSummary, type OpenDirectionComment } from './feedback-report.ts';
export { FEEDBACK_WITHDRAWALS_FIELD } from './feedback-withdrawals.ts';

export const VERDICTS = ['accepted', 'bounced', 'provisional'] as const;
export const ANSWER_WAS = ['user', 'delegated', 'not-asked'] as const;

/** The `source` of a guide sentence added from feedback on version `n`. */
export function feedbackSource(n: number): string {
  return `polish feedback, v${n}`;
}

/** Validate an explicit delegated feedback ask against one current or historical answer. */
function feedbackAsk(item: Item, ctx: Pick<Ctx, 'collection'>, ask: Json | undefined): { code: string; message: string } | null {
  if (typeof ask !== 'string' || !WAYPOINT_ASKS[item.id]?.some((entry) => entry.id === ask)) {
    return { code: 'FEEDBACK_ASK_UNKNOWN', message: `guide '${item.id}' has no ask ${JSON.stringify(ask ?? null)}; name a canonical ask recorded by this guide` };
  }
  const recorded = askAnswers(item, ctx, ask);
  if (recorded.length === 0) return { code: 'FEEDBACK_ASK_UNRECORDED', message: `guide '${item.id}' does not record ask '${ask}'; record its delegation before naming it in feedback` };
  if (!recorded.some((answer) => asArray(answer.asks).some((entry) => isObject(entry) && entry.id === ask && entry.state === 'delegated'))) {
    return { code: 'FEEDBACK_ASK_STATE', message: `guide '${item.id}' ask '${ask}' is not delegated; use the user's answer as the feedback cause` };
  }
  return null;
}

export function openDirectionFeedback(report: Pick<CheckReport, 'warnings' | 'feedback'>): FeedbackSummary[] {
  const paths = new Set(report.warnings.filter(finding => finding.code === 'FEEDBACK_OPEN').map(finding => finding.path));
  return report.feedback.filter(row => row.review === 'direction-review' && paths.has(row.verdict));
}

function routedCommentFinding(ctx: Pick<Ctx, 'collection'>, item: Item | undefined, version: number, verdict: JsonObject, route: JsonObject, path: string) {
  const added = item?.kind === 'waypoint' && answersOf(item, ctx).some(answer => asArray(answer.additions).some(add =>
    isObject(add) && add.source === feedbackSource(version) && add.review_act === verdict.source
    && add.by === verdict.by && add.at === route.at && add.verbatim === route.verbatim));
  if (added) return undefined;
  return { code: 'FEEDBACK_NOT_ADDED', path,
    message: `${path}: restore the exact routed owner comment in interview.waypoints[${String(route.item)}].guide.additions[] or its answer history` };
}

// Keep dependencies on the checker here so the feedback helpers can be imported independently.
function feedbackReaders(): FeedbackReaders {
  return { asArray, asString, isObject };
}

function withdrawalChecks(json: FeedbackReaders, project: JsonObject, items: readonly Item[]) {
  return { ...json, isCurrentPath: () => isCurrentPathProject(project, items), ownerChatAuthorityFinding };
}

/** Shared reference validation. Historical records retain their original target rules. */
export function feedbackReferenceFinding(project: JsonObject, n: number, ref: Json, path: string, humanBounce = false): { code: string; path: string; message: string } | null {
  return referenceFinding(feedbackReaders(), project, n, ref, path, humanBounce);
}

export function directionFeedbackRefFinding(path: string, why: string): Finding {
  return invalidDirectionRef(path, why);
}

/** Validated `<version>:<verdict>` pairs withdrawn in owner chat on the current path. */
export function withdrawnDirectionVerdicts(project: JsonObject, now = Infinity): Set<string> {
  if (project[FEEDBACK_WITHDRAWALS_FIELD] === undefined) return new Set();
  const json = feedbackReaders();
  const versions = versionsOf(json, project);
  const directionNode = isObject(project.current) ? project.current.direction : undefined;
  const direction = isObject(directionNode) ? directionNode : undefined;
  const currentRefs = currentDirectionFeedbackRefs(json, direction, []);
  const directionAt = Date.parse(asString(direction?.at) ?? '');
  const answeredBy = new Map<string, number[]>();
  for (const v of versions) {
    for (const ref of refsOf(json, v)) {
      if (!referenceFinding(json, project, v.n, { version: ref.version, verdict: ref.verdict }, '', false)) {
        const key = `${ref.version}:${ref.verdict}`;
        answeredBy.set(key, [...(answeredBy.get(key) ?? []), v.n]);
      }
    }
  }
  const items = collectItems(project, { collection: null });
  return collectFeedbackWithdrawals(
    project, versions, answeredBy, currentRefs, directionAt, [], now, withdrawalChecks(json, project, items),
  );
}

/** Feedback refusals and warnings, appended to the context; returns one summary per human bounced verdict. */
export function checkFeedback(ctx: Ctx, now = Infinity): FeedbackSummary[] {
  const json = feedbackReaders();
  const versions = versionsOf(json, ctx.project);
  const directionNode = isObject(ctx.project.current) ? ctx.project.current.direction : undefined;
  const direction = isObject(directionNode) ? directionNode : undefined;
  const adopted = isObject(direction?.adopted) ? direction.adopted.version : undefined;
  const currentRefs = currentDirectionFeedbackRefs(json, direction, ctx.refusals);
  const currentLeaves = adopted === undefined ? asArray(direction?.leaves_feedback).filter(isObject) : [];
  const directionAt = Date.parse(asString(direction?.at) ?? '');
  const summaries: FeedbackSummary[] = [];
  const push = (code: string, path: string, message: string): void => {
    ctx.refusals.push({ code, path, message });
  };
  const routes = new Map<string, { path: string; route: JsonObject }>();
  asArray(ctx.project.review_acts).forEach((entry, index) => {
    if (isObject(entry) && entry.kind !== 'interview-picks' && isObject(entry.feedback_route)) {
      routes.set(`${entry.version}:${entry.verdict}`, { path: `review_acts[${index}].feedback_route`, route: entry.feedback_route });
    }
  });

  // Every answering ref points at a verdict of an earlier version.
  const answeredBy = new Map<string, number[]>();
  for (const v of versions) {
    for (const ref of refsOf(json, v)) {
      const path = `${v.path}.answers_feedback[${ref.index}]`;
      const problem = referenceFinding(json, ctx.project, v.n, { version: ref.version, verdict: ref.verdict }, path, false);
      if (problem) {
        push(problem.code, problem.path, problem.message);
        continue;
      }
      const key = `${ref.version}:${ref.verdict}`;
      answeredBy.set(key, [...(answeredBy.get(key) ?? []), v.n]);
    }
  }
  const withdrawnByRelay = collectFeedbackWithdrawals(
    ctx.project, versions, answeredBy, currentRefs, directionAt, ctx.refusals, now, withdrawalChecks(json, ctx.project, ctx.items),
  );

  for (const v of versions) {
    const verdicts = asArray(v.record.verdicts);
    verdicts.forEach((d, index) => {
      const path = `${v.path}.verdicts[${index}]`;
      if (!isObject(d)) {
        push('VERDICT_MALFORMED', path, `${path}: a verdict is { by, at, review, verdict, verbatim, source, on_items[] }`);
        return;
      }
      if ((d.carried_from_draft !== undefined || typeof d.source === 'string' && d.source.startsWith('carried from draft review act '))
        && !validCarriedRigDraftVerdict(ctx.dir, ctx.project, v.record, d)) {
        push('REVIEW_ACT_LEDGER_INVALID', path, `${path}: carried approval differs from its draft act or registered inputs; restore the original act and bindings or review the version again`);
      }
      const preInterview = v.record.pre_interview === true;
      // Imported verdict shape is checked by checkPreInterview, also at handoff.
      if (!preInterview) {
        const problems: string[] = [];
        for (const k of ['by', 'at', 'verbatim']) if (asString(d[k]) === null) problems.push(`no ${k}`);
        if (!(VERDICTS as readonly string[]).includes(d.verdict as string)) problems.push(`verdict is ${JSON.stringify(d.verdict ?? null)} (${VERDICTS.join(', ')})`);
        if (!(typeof d.review === 'string' && Object.hasOwn(REVIEW_ACCEPTS, d.review))) problems.push(`review is ${JSON.stringify(d.review ?? null)} (${Object.keys(REVIEW_ACCEPTS).join(', ')})`);
        if (!Array.isArray(d.on_items)) problems.push('on_items is not a list');
        if (problems.length > 0) push('VERDICT_MALFORMED', path, `${path}: ${problems.join('; ')}`);
      }

      const counts = { user: 0, delegated: 0, not_asked: 0 };
      const routed = routes.get(`${v.n}:${index}`);
      if (routed) {
        const item = itemFor(ctx, String(routed.route.item));
        const problem = routedCommentFinding(ctx, item, v.n, d, routed.route, routed.path);
        if (problem) push(problem.code, problem.path, problem.message);
        counts.not_asked++;
      }
      asArray(d.on_items).forEach((raw, j) => {
        const ipath = `${path}.on_items[${j}]`;
        const id = isObject(raw) ? asString(raw.id) : null;
        const was = isObject(raw) ? raw.answer_was : undefined;
        if (id === null || !(ANSWER_WAS as readonly Json[]).includes(was ?? null)) {
          push('VERDICT_MALFORMED', ipath, `${ipath}: an item is { "id": <answer id>, "answer_was": ${ANSWER_WAS.map((a) => `"${a}"`).join(' | ')} }`);
          return;
        }
        if (was === 'user') counts.user++;
        else if (was === 'delegated') counts.delegated++;
        else counts.not_asked++;
        const item = itemFor(ctx, id);
        if (item === undefined) {
          push('FEEDBACK_ITEM_UNKNOWN', ipath, `${ipath}: '${id}' is no framing, waypoint or post item of this interview; feedback about a decision no waypoint reaches goes to the waypoint it belongs to (an x_ prompt there, INTERVIEW.md § Questions outside this set)`);
          return;
        }
        if (was === 'delegated' && !preInterview) {
          if (isObject(raw) && 'ask' in raw) {
            const problem = feedbackAsk(item, ctx, raw.ask);
            if (problem !== null) push(problem.code, ipath, `${ipath}: ${problem.message}`);
          } else if (answersOf(item, ctx).some((answer) => Array.isArray(answer.asks))) {
            ctx.warnings.push({ code: 'FEEDBACK_ASK_MISSING', path: ipath, message: `${ipath}: guide '${id}' has per-ask coverage; add ask naming the delegated ask this feedback concerns` });
          }
        }
        // Historical feedback predates the guide. Its record is retained here,
        // never promoted into a quotation or an invented interview answer.
        if (was !== 'not-asked' || preInterview) return;
        // The sentence lands in the guide: an addition marked with this version, quoted from this verdict.
        const verbatim = asString(d.verbatim) ?? '';
        const added = answersOf(item, ctx).some((a) =>
          asArray(a.additions).some(
            (add) => isObject(add) && add.source === feedbackSource(v.n) && typeof add.verbatim === 'string' && add.verbatim !== '' && verbatim.includes(add.verbatim),
          ),
        );
        if (!added) {
          push(
            'FEEDBACK_NOT_ADDED',
            ipath,
            `${ipath}: '${id}' was not asked, and ${item.path} has no additions[] entry with source "${feedbackSource(v.n)}" quoting this verdict; the feedback becomes a guide sentence before the next version is built — never a silent fix`,
          );
        }
      });

      if (d.verdict !== 'bounced' || !isHuman(asString(d.by))) return;
      // The last human verdict of a review decides: a later acceptance on the same version withdraws the bounce.
      const withdrawnByAcceptance = verdicts
        .slice(index + 1)
        .some((later) => isObject(later) && later.review === d.review && later.verdict === 'accepted' && isHuman(asString(later.by)));
      const key = `${v.n}:${index}`;
      const withdrawnByOwner = withdrawnByRelay.has(key);
      const withdrawn = withdrawnByAcceptance || withdrawnByOwner;
      const by = answeredBy.get(key) ?? [];
      const unresolved = !withdrawn && by.length === 0;
      const later = unresolved ? versions.filter((x) => x.n > v.n).map((x) => `v${x.n}`) : [];
      const openDirection = unresolved && later.length === 0 && v.record.kind === 'post' && d.review === 'direction-review';
      const answeredByCurrent = v.record.kind === 'post' && d.review === 'direction-review' && currentRefs.has(key)
        && versions.filter(version => version.n === v.n).length === 1
        && Date.parse(asString(d.at) ?? '') <= directionAt;
      if (answeredByCurrent) currentRefs.delete(key);
      const matchingLeaves = openDirection && !answeredByCurrent && Date.parse(asString(d.at) ?? '') <= directionAt
        && versions.filter(version => version.n === v.n).length === 1
        ? currentLeaves.filter(row => row.version === v.n && row.verdict === index) : [];
      const leave = matchingLeaves.length === 1 ? matchingLeaves[0] : undefined;
      const details = directionFeedbackLeaveDetails(leave?.next, leave?.reason);
      const leftOpen = details && { version: v.n, verdict: index, ...details };
      const openDirectionComment: OpenDirectionComment | undefined =
        openDirection && !answeredByCurrent && v.n === adopted && typeof d.verbatim === 'string'
          ? { field: 'current.direction', verdict: path, by: asString(d.by), at: asString(d.at),
            source: d.source ?? null, verbatim: d.verbatim, on_items: asArray(d.on_items) }
          : undefined;
      summaries.push({
        verdict: path,
        version: v.n,
        index,
        review: asString(d.review),
        by: asString(d.by),
        at: asString(d.at),
        items: counts,
        answered_by: by,
        ...(answeredByCurrent ? { answered_by_current_direction: true } as const : {}),
        ...(leftOpen ? { left_open_by_current_direction: leftOpen } : {}),
        withdrawn,
        ...(withdrawnByOwner ? { withdrawn_by_owner: true } as const : {}),
        ...(openDirectionComment ? { open_direction_comment: openDirectionComment } : {}),
      });
      if (!unresolved || answeredByCurrent) return;
      if (later.length > 0) {
        push(
          'FEEDBACK_UNANSWERED',
          path,
          `${path}: v${v.n} was bounced, and ${later.join(', ')} ${later.length === 1 ? 'was' : 'were'} built since without listing it in answers_feedback ({ "version": ${v.n}, "verdict": ${index} }); the next version answers the feedback it was built from`,
        );
      } else {
        const message = leftOpen
          ? `${path}: the current take leaves this verdict open for the ${leftOpen.next}. Agent's reason: ${JSON.stringify(leftOpen.reason)}`
          : openDirectionComment
          ? `${path}: current.direction uses bounced v${v.n}. Open comment from ${openDirectionComment.by}: ${JSON.stringify(openDirectionComment.verbatim)}. Use this feedback when rebuilding current.direction.`
          : `${path}: v${v.n} was bounced and no later version is built yet; the next version lists { "version": ${v.n}, "verdict": ${index} } in answers_feedback`;
        ctx.warnings.push({ code: 'FEEDBACK_OPEN', path, message });
        if (openDirection && ctx.stage === 'accepted') {
          ctx.warnings.push({ code: 'DIRECTION_FEEDBACK_OPEN_AT_ACCEPTED', path,
            message: `${path}: the recorded stage is accepted with this verdict still open. Record a take that answers it with --answers-feedback ${key}, or relay the owner's withdrawal with rig-create feedback withdraw ${key}` });
        }
      }
    });
  }
  for (const [key, path] of currentRefs) {
    ctx.refusals.push(directionFeedbackRefFinding(path, `${key} does not identify a retained human direction-review bounce at or before the current output`));
  }
  return summaries;
}
