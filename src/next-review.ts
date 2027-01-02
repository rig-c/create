import { isDeepStrictEqual as equal } from 'node:util';
import { asArray, isObject, type Finding } from './check-context.ts';
import { shellWord } from './job-acts.ts';
import { readStandingReviewComments, standingReadEnforced } from './check-review-comments.ts';
import { readWriterBinding } from './job-outbox.ts';
import { PAUSED_STAGE } from './stages.ts';
import type { JsonObject } from './templates.ts';
import { rigVisibleSwayMove } from './next-stale.ts';
import { activeOwnerRule, barRuleOutput } from './plan-bar-amendments.ts';
import { readVisibleSwayRule } from './visible-sway.ts';
import { type NextMove, type NextReport } from './next-report.ts';

function boundJob(dir: string): boolean {
  try { return readWriterBinding(dir) !== null; }
  catch { return false; }
}

export function withStandingReviewComments(dir: string, report: NextReport): NextReport {
  const { acts, unavailable } = readStandingReviewComments(dir);
  const readCommand = `rig-create job acts ${shellWord(dir)} --json --omit-images`;
  const isHandoff = (move: NextMove) => move.command?.startsWith('rig-create handoff ') === true;
  // Only a refused read withholds handoff; a warned read (earlier or undated binding) keeps it after the resolving moves.
  const blocked = report.stage === 'accepted' && (acts.some(act => act.recordedOutput !== undefined)
    || (unavailable !== undefined && standingReadEnforced(unavailable.bindingCreatedAt) && report.moves.some(isHandoff)));
  if (blocked) {
    report = { ...report, accepted: false, moves: report.moves.filter(move => !isHandoff(move)) };
  }
  if (unavailable && report.stage !== 'accepted') {
    return { ...report, warnings: [...(report.warnings ?? []), unavailable.finding] };
  }
  if (unavailable) {
    // At accepted the read gates handoff, so the moves that resolve it come first.
    const field = 'review_comments';
    const { reopen, close, relocated } = unavailable.resolution;
    const resolving: NextMove[] = [
      ...(reopen === undefined ? [] : [{ role: 'agent' as const, field, awaits: field, command: reopen,
        act: relocated ? 'Start a new Review job and wait for its URL. Pending acts stay with the previous job.'
          : `Reopen the bound Review host, then read its pending comments with ${readCommand}.` }]),
      { role: 'agent', field, awaits: field, command: close,
        act: relocated ? 'After the new job is ready, optionally close it from a second terminal while the first remains open.'
          : 'Or close the Review job, which removes the binding.' },
    ];
    return {
      ...report, awaits: [...new Set([...report.awaits, field])], moves: [...resolving, ...report.moves],
      warnings: [...(report.warnings ?? []), unavailable.finding],
    };
  }
  if (!blocked && report.stage === 'accepted' && report.moves.some(isHandoff) && boundJob(dir)) {
    // A reachable job left open after acceptance is read again on every check; closing it ends that read.
    const field = 'review_job';
    const close: NextMove = { role: 'agent', field, awaits: field, command: `rig-create job close ${shellWord(dir)}`,
      act: "Close the Review job: it ends the review job, and the acceptance's direction publication citation stays valid without it." };
    const at = report.moves.findIndex(isHandoff);
    report = { ...report, awaits: [...new Set([...report.awaits, field])], moves: [...report.moves.slice(0, at), close, ...report.moves.slice(at)] };
  }
  const fields: string[] = [];
  let hasPendingOutputIngest = false;
  const moves = acts.flatMap((act): NextMove[] => {
    if (act.command === null) return [];
    if (act.recordedOutput !== undefined) hasPendingOutputIngest = true;
    const field = `review_comments[${act.actId}]`;
    fields.push(field);
    return [
      { role: 'agent', field, awaits: field, command: readCommand, act: `Read Review comment act ${act.actId}.` },
      {
        role: 'agent', field, awaits: field, command: act.command,
        ...(act.runnable_command === undefined ? {} : { runnable_command: act.runnable_command }),
        act: `Record Review comment act ${act.actId}.`,
      },
    ];
  });
  if (moves.length === 0) return report;
  const withIngest = [...moves, ...report.moves];
  if (!hasPendingOutputIngest) return { ...report, awaits: [...new Set([...report.awaits, ...fields])], moves: withIngest };
  // Remove a refused acceptance only when an existing ingestion command can resolve it.
  const available = withIngest.filter(move => !move.command?.startsWith('rig-create advance accepted '));
  const removed = withIngest.filter(move => !available.includes(move));
  const awaits = [...new Set([...report.awaits, ...fields])].filter(field =>
    !removed.some(move => move.awaits === field) || available.some(move => move.awaits === field));
  return { ...report, awaits, moves: available };
}

export function visibleSwayRepair(dir: string, project: JsonObject, projectHash: string, finding: Finding, now: number) {
  const steps = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject);
  const active = steps.flatMap(step => {
    if (barRuleOutput(step) !== 'rig') return [];
    const rule = readVisibleSwayRule(activeOwnerRule(project, step, now)?.rule);
    return rule ? [{ rule, field: `plan.steps[${String(step.id)}].rule` }] : [];
  });
  const rule = active.find(step => step.field === finding.path)?.rule;
  if (rule && active.every(step => equal(step.rule, rule))) {
    return rigVisibleSwayMove(dir, project, projectHash, finding, rule, shellWord, now);
  }
}

/** An unmet producer bar is a check warning until the step finishes; next names it and its remedy either way. */
export function withVisibleSwayRemedies(next: NextReport, checked: Finding[], repair?: (finding: Finding) => NextMove | undefined): NextReport {
  const shown = [...next.refusals, ...(next.warnings ?? [])];
  const missing = checked.filter(finding => !shown.some(seen => seen.code === finding.code
    && ('path' in seen ? seen.path : seen.field) === finding.path));
  const report = missing.length ? { ...next, warnings: [...(next.warnings ?? []), ...missing] } : next;
  const findings = [...report.refusals, ...(report.warnings ?? [])].filter(finding => finding.code.startsWith('VISIBLE_SWAY_'));
  if (!findings.length) return report;
  const staleRigInputs = shown.some(finding => finding.code === 'OUTPUT_STALE'
    && ['current.parts', 'current.rig'].includes('path' in finding ? finding.path : finding.field));
  const moves: NextMove[] = findings.map(finding => {
    const field = 'path' in finding ? finding.path : finding.field;
    if (report.stage !== PAUSED_STAGE && !staleRigInputs && finding.code === 'VISIBLE_SWAY_REQUIRED') {
      const move = repair?.({ code: finding.code, path: field, message: finding.message });
      if (move) return move;
    }
    return { role: 'agent', command: null, field, awaits: field, act: finding.message };
  });
  const fields = [...new Set(moves.map(move => move.field))].filter(field => !report.awaits.includes(field));
  return { ...report, awaits: [...report.awaits, ...fields], moves: [...moves, ...report.moves] };
}

/**
 * An accepted current project ends either finished (accepted, no move, no refusal) or with a move or a refusal
 * to resolve. A report with none of these would leave the agent at a dead end.
 */
export function acceptedHasMove(report: NextReport): NextReport {
  if (report.stage === 'accepted' && !report.accepted && report.moves.length === 0 && report.refusals.length === 0) {
    throw new Error('next: an unfinished accepted project has no move and no refusal');
  }
  return report;
}
